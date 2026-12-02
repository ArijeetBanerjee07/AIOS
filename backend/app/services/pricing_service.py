"""Live & verified multi-cloud pricing catalog with Neon DB 24h TTL caching.

- AWS: Unauthenticated live public pricing feed (AmazonECS Fargate ARM + Spot + EKS $73/mo fee)
- Azure: Unauthenticated live Azure Retail Prices API (eastus Linux VMs + Spot)
- GCP: Verified 2026 E2 / GKE rates (live via optional GCP_BILLING_API_KEY)
- DigitalOcean: Verified 2026 Droplet rates with Spot disabled on CPU Droplets (live via optional DO_API_TOKEN)
"""

from __future__ import annotations

import copy
import json
import time
from datetime import datetime, timezone
from typing import Any

import httpx
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db.models import CloudPricingCacheModel
from app.schemas.advisor import CloudProvider

HOURS_PER_MONTH = 730.0
CACHE_TTL_SECONDS = 24 * 60 * 60

# Verified 2026 baseline catalog (used immediately when offline or optional keys are unset)
VERIFIED_PROVIDER_CATALOG: dict[str, dict[str, Any]] = {
    "aws": {
        "vcpu": 23.64,
        "ram_gb": 2.60,
        "spot_mult": 0.35,
        "spot_supported": True,
        "control_plane_monthly_usd": 73.0,
        "control_plane_label": "Managed EKS Control Plane (+$73/mo)",
        "note": "AWS us-east-1 (Graviton2 / Fargate ARM) • Spot ~65% off; optional +$73/mo EKS control plane.",
        "pricing_source": "Verified 2026 List Rates",
        "pricing_is_live": False,
        "skus": [
            (350, 512, "AWS t4g.micro (~$6.13/mo · 2 vCPU, 1 GiB)"),
            (650, 1024, "AWS t4g.small (~$12.26/mo · 2 vCPU, 2 GiB)"),
            (1100, 2048, "AWS t4g.medium (~$24.53/mo · 2 vCPU, 4 GiB)"),
            (1800, 4096, "AWS c6g.large (~$49.64/mo · 2 vCPU, 4 GiB)"),
            (99999, 99999, "AWS m6g.large (~$56.21/mo · 2 vCPU, 8 GiB)"),
        ],
    },
    "gcp": {
        "vcpu": 21.80,
        "ram_gb": 2.92,
        "spot_mult": 0.35,
        "spot_supported": True,
        "control_plane_monthly_usd": 73.0,
        "control_plane_label": "GKE Additional Cluster (+$73/mo; 1st zonal cluster free)",
        "note": "GCP us-central1 (E2) • Spot ~65% off; 1st GKE zonal cluster free, additional +$73/mo.",
        "pricing_source": "Verified 2026 List Rates",
        "pricing_is_live": False,
        "skus": [
            (350, 512, "GCP e2-micro (~$6.11/mo · 2 shared vCPU, 1 GiB)"),
            (650, 1024, "GCP e2-small (~$12.23/mo · 2 shared vCPU, 2 GiB)"),
            (1100, 2048, "GCP e2-medium (~$24.53/mo · 2 vCPU, 4 GiB)"),
            (1800, 4096, "GCP e2-standard-2 (~$48.92/mo · 2 vCPU, 8 GiB)"),
            (99999, 99999, "GCP n2-standard-2 (~$71.00/mo · 2 vCPU, 8 GiB)"),
        ],
    },
    "azure": {
        "vcpu": 24.80,
        "ram_gb": 3.10,
        "spot_mult": 0.35,
        "spot_supported": True,
        "control_plane_monthly_usd": 0.0,
        "control_plane_label": "AKS Standard Control Plane ($0 free tier)",
        "note": "Azure East US (Linux VMs) • Spot ~65% off; AKS Standard control plane included ($0).",
        "pricing_source": "Verified 2026 List Rates",
        "pricing_is_live": False,
        "skus": [
            (350, 512, "Azure Standard_B1s (~$7.59/mo · 1 vCPU, 1 GiB)"),
            (650, 1024, "Azure Standard_B2s (~$30.37/mo · 2 vCPU, 4 GiB)"),
            (1100, 2048, "Azure Standard_D2s_v5 (~$70.08/mo · 2 vCPU, 8 GiB)"),
            (1800, 4096, "Azure Standard_F2s_v2 (~$62.05/mo · 2 vCPU, 4 GiB)"),
            (99999, 99999, "Azure Standard_D4s_v5 (~$140.16/mo · 4 vCPU, 16 GiB)"),
        ],
    },
    "digitalocean": {
        "vcpu": 18.0,
        "ram_gb": 3.0,
        "spot_mult": 1.0,
        "spot_supported": False,
        "control_plane_monthly_usd": 0.0,
        "control_plane_label": "DOKS Control Plane ($0 free)",
        "note": "DigitalOcean DOKS • Free control plane; Spot unavailable on standard CPU Droplets.",
        "pricing_source": "Verified 2026 List Rates",
        "pricing_is_live": False,
        "skus": [
            (350, 512, "DO Basic s-1vcpu-1gb ($6/mo · 1 vCPU, 1 GiB)"),
            (650, 1024, "DO Basic s-1vcpu-2gb ($12/mo · 1 vCPU, 2 GiB)"),
            (1100, 2048, "DO Basic s-2vcpu-4gb ($24/mo · 2 vCPU, 4 GiB)"),
            (1800, 4096, "DO CPU-Optimized c-2 ($42/mo · 2 vCPU, 4 GiB)"),
            (99999, 99999, "DO Basic s-4vcpu-8gb ($48/mo · 4 vCPU, 8 GiB)"),
        ],
    },
}

_MEMORY_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}


def _extract_aws_price(terms: dict[str, Any], sku: str) -> float | None:
    sku_terms = terms.get(sku)
    if not sku_terms:
        return None
    first_offer = next(iter(sku_terms.values()), None)
    if not first_offer:
        return None
    dim = next(iter(first_offer.get("priceDimensions", {}).values()), None)
    if not dim:
        return None
    usd = dim.get("pricePerUnit", {}).get("USD")
    try:
        val = float(usd)
        return val if val > 0 else None
    except (TypeError, ValueError):
        return None


def _fetch_live_aws() -> dict[str, Any] | None:
    """Fetch live unauthenticated AWS Fargate ARM/x86 & Spot hourly rates for us-east-1."""
    url = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonECS/current/us-east-1/index.json"
    with httpx.Client(timeout=8.0) as client:
        resp = client.get(url)
        resp.raise_for_status()
        data = resp.json()

    products = data.get("products", {})
    terms = data.get("terms", {}).get("OnDemand", {})

    arm_vcpu_hr: float | None = None
    arm_gb_hr: float | None = None
    x86_vcpu_hr: float | None = None
    x86_spot_vcpu_hr: float | None = None

    for sku, prod in products.items():
        usage = str(prod.get("attributes", {}).get("usagetype", ""))
        price = _extract_aws_price(terms, sku)
        if price is None:
            continue
        if usage == "USE1-Fargate-ARM-vCPU-Hours:perCPU":
            arm_vcpu_hr = price
        elif usage == "USE1-Fargate-ARM-GB-Hours":
            arm_gb_hr = price
        elif usage == "USE1-Fargate-vCPU-Hours:perCPU":
            x86_vcpu_hr = price
        elif "Fargate-Spot" in usage and "vCPU-Hours" in usage and "Windows" not in usage:
            x86_spot_vcpu_hr = price

    if arm_vcpu_hr is None or arm_gb_hr is None:
        return None

    cfg = copy.deepcopy(VERIFIED_PROVIDER_CATALOG["aws"])
    cfg["vcpu"] = round(arm_vcpu_hr * HOURS_PER_MONTH, 2)
    cfg["ram_gb"] = round(arm_gb_hr * HOURS_PER_MONTH, 2)
    if x86_vcpu_hr and x86_spot_vcpu_hr and 0.1 <= (x86_spot_vcpu_hr / x86_vcpu_hr) <= 0.85:
        cfg["spot_mult"] = round(x86_spot_vcpu_hr / x86_vcpu_hr, 2)
    cfg["pricing_source"] = "Live AWS Pricing Feed"
    cfg["pricing_is_live"] = True
    cfg["note"] = (
        f"AWS us-east-1 Live Feed (${cfg['vcpu']}/vCPU·mo, ${cfg['ram_gb']}/GB·mo) • "
        f"Spot ~{int(round((1 - cfg['spot_mult']) * 100))}% off; optional +$73/mo EKS control plane."
    )
    return cfg


def _fetch_live_azure() -> dict[str, Any] | None:
    """Fetch live unauthenticated Azure Retail Prices for East US Linux VMs & Spot."""
    target_skus = {
        "Standard_B1s": (1.0, 1.0, (350, 512)),
        "Standard_B2s": (2.0, 4.0, (650, 1024)),
        "Standard_D2s_v5": (2.0, 8.0, (1100, 2048)),
        "Standard_F2s_v2": (2.0, 4.0, (1800, 4096)),
        "Standard_D4s_v5": (4.0, 16.0, (99999, 99999)),
    }
    sku_filter = " or ".join(f"armSkuName eq '{s}'" for s in target_skus)
    odata_filter = (
        f"serviceName eq 'Virtual Machines' and armRegionName eq 'eastus' "
        f"and priceType eq 'Consumption' and ({sku_filter})"
    )

    with httpx.Client(timeout=8.0) as client:
        resp = client.get(
            "https://prices.azure.com/api/retail/prices",
            params={"api-version": "2023-01-01-preview", "$filter": odata_filter},
        )
        resp.raise_for_status()
        items = resp.json().get("Items", [])

    ondemand_hourly: dict[str, float] = {}
    spot_ratios: list[float] = []

    for item in items:
        product_name = str(item.get("productName", ""))
        meter_name = str(item.get("meterName", ""))
        sku_name = str(item.get("armSkuName", ""))
        unit = str(item.get("unitOfMeasure", ""))
        price = item.get("retailPrice")
        if "Windows" in product_name or "Low Priority" in meter_name or unit != "1 Hour":
            continue
        if sku_name not in target_skus or not isinstance(price, (int, float)) or price <= 0:
            continue
        if "Spot" in meter_name:
            if sku_name in ondemand_hourly and ondemand_hourly[sku_name] > 0:
                ratio = float(price) / ondemand_hourly[sku_name]
                if 0.1 <= ratio <= 0.85:
                    spot_ratios.append(ratio)
        else:
            existing = ondemand_hourly.get(sku_name)
            if existing is None or float(price) < existing:
                ondemand_hourly[sku_name] = float(price)

    # Second pass for Spot ratios in case Spot rows arrived before On-Demand rows
    if not spot_ratios:
        for item in items:
            product_name = str(item.get("productName", ""))
            meter_name = str(item.get("meterName", ""))
            sku_name = str(item.get("armSkuName", ""))
            price = item.get("retailPrice")
            if "Windows" not in product_name and "Spot" in meter_name and sku_name in ondemand_hourly and price:
                ratio = float(price) / ondemand_hourly[sku_name]
                if 0.1 <= ratio <= 0.85:
                    spot_ratios.append(ratio)

    if len(ondemand_hourly) < 2:
        return None

    cfg = copy.deepcopy(VERIFIED_PROVIDER_CATALOG["azure"])
    live_skus: list[tuple[int, int, str]] = []
    vcpu_samples: list[float] = []

    for sku_name, (vcpus, ram_gb, (max_cpu, max_mem)) in target_skus.items():
        hr = ondemand_hourly.get(sku_name)
        if hr:
            mo = round(hr * HOURS_PER_MONTH, 2)
            live_skus.append((max_cpu, max_mem, f"Azure {sku_name} (~${mo:.2f}/mo · {int(vcpus)} vCPU, {int(ram_gb)} GiB)"))
            # Derive effective per-vCPU compute rate after standard $3.10/GB RAM allocation
            est_vcpu_rate = max(6.0, (mo - ram_gb * 3.10) / max(vcpus, 1.0))
            vcpu_samples.append(est_vcpu_rate)
        else:
            fallback = next((s for s in cfg["skus"] if s[0] == max_cpu and s[1] == max_mem), None)
            if fallback:
                live_skus.append(fallback)

    if vcpu_samples:
        cfg["vcpu"] = round(sum(vcpu_samples) / len(vcpu_samples), 2)
    if spot_ratios:
        cfg["spot_mult"] = round(sum(spot_ratios) / len(spot_ratios), 2)
    cfg["skus"] = live_skus
    cfg["pricing_source"] = "Live Azure Retail API"
    cfg["pricing_is_live"] = True
    cfg["note"] = (
        f"Azure East US Live API (~${cfg['vcpu']}/vCPU·mo) • "
        f"Live Spot ~{int(round((1 - cfg['spot_mult']) * 100))}% off; AKS control plane $0."
    )
    return cfg


def _fetch_live_gcp(api_key: str) -> dict[str, Any] | None:
    """Fetch live GCP E2 Compute Engine SKU prices when optional GCP_BILLING_API_KEY is configured."""
    if not api_key:
        return None
    url = "https://cloudbilling.googleapis.com/v1/services/6F81-5844-456A/skus"
    with httpx.Client(timeout=8.0) as client:
        resp = client.get(url, params={"key": api_key, "currencyCode": "USD", "pageSize": 200})
        resp.raise_for_status()
        skus = resp.json().get("skus", [])

    e2_core_hr: float | None = None
    e2_ram_hr: float | None = None
    for sku in skus:
        desc = str(sku.get("description", ""))
        regions = sku.get("serviceRegions", [])
        if "us-central1" not in regions:
            continue
        expr = (sku.get("pricingInfo") or [{}])[0].get("pricingExpression", {})
        tiered = (expr.get("tieredRates") or [{}])[0].get("unitPrice", {})
        units = float(tiered.get("units", 0) or 0) + float(tiered.get("nanos", 0) or 0) / 1e9
        if units <= 0:
            continue
        if desc.startswith("E2 Instance Core running in Americas"):
            e2_core_hr = units
        elif desc.startswith("E2 Instance Ram running in Americas"):
            e2_ram_hr = units

    if e2_core_hr is None or e2_ram_hr is None:
        return None

    cfg = copy.deepcopy(VERIFIED_PROVIDER_CATALOG["gcp"])
    cfg["vcpu"] = round(e2_core_hr * HOURS_PER_MONTH, 2)
    cfg["ram_gb"] = round(e2_ram_hr * HOURS_PER_MONTH, 2)
    cfg["pricing_source"] = "Live GCP Billing API"
    cfg["pricing_is_live"] = True
    cfg["note"] = (
        f"GCP us-central1 Live Billing API (${cfg['vcpu']}/vCPU·mo, ${cfg['ram_gb']}/GB·mo) • "
        "1st GKE zonal cluster free, additional +$73/mo."
    )
    return cfg


def _fetch_live_do(token: str) -> dict[str, Any] | None:
    """Fetch live DigitalOcean Droplet sizes when optional DO_API_TOKEN is configured."""
    if not token:
        return None
    with httpx.Client(timeout=8.0) as client:
        resp = client.get(
            "https://api.digitalocean.com/v2/sizes",
            headers={"Authorization": f"Bearer {token}"},
            params={"per_page": 100},
        )
        resp.raise_for_status()
        sizes = resp.json().get("sizes", [])

    basic_sizes = [s for s in sizes if s.get("available") and str(s.get("slug", "")).startswith("s-")]
    if not basic_sizes:
        return None

    cfg = copy.deepcopy(VERIFIED_PROVIDER_CATALOG["digitalocean"])
    by_slug = {s["slug"]: s for s in basic_sizes}
    mapped_skus: list[tuple[int, int, str]] = []
    tiers = [
        ("s-1vcpu-1gb", 350, 512),
        ("s-1vcpu-2gb", 650, 1024),
        ("s-2vcpu-4gb", 1100, 2048),
        ("s-4vcpu-8gb", 99999, 99999),
    ]
    for slug, max_cpu, max_mem in tiers:
        item = by_slug.get(slug)
        if item:
            mo = item.get("price_monthly", 0)
            vcpus = item.get("vcpus", 1)
            ram_gib = round(item.get("memory", 1024) / 1024.0, 1)
            mapped_skus.append((max_cpu, max_mem, f"DO {slug} (${mo}/mo · {vcpus} vCPU, {ram_gib:g} GiB)"))
    if mapped_skus:
        cfg["skus"] = mapped_skus
    cfg["pricing_source"] = "Live DigitalOcean API"
    cfg["pricing_is_live"] = True
    return cfg


def _fetch_live_for_provider(provider: CloudProvider) -> dict[str, Any] | None:
    settings = get_settings()
    try:
        if provider == "aws":
            return _fetch_live_aws()
        if provider == "azure":
            return _fetch_live_azure()
        if provider == "gcp":
            return _fetch_live_gcp(settings.gcp_billing_api_key.strip())
        if provider == "digitalocean":
            return _fetch_live_do(settings.do_api_token.strip())
    except Exception:
        return None
    return None


def get_provider_pricing(provider: CloudProvider, db: Session | None = None) -> dict[str, Any]:
    """Return live or verified 2026 provider pricing using 24h in-memory + Neon DB cache."""
    now_ts = time.time()
    cached = _MEMORY_CACHE.get(provider)
    if cached and (now_ts - cached[0]) < CACHE_TTL_SECONDS:
        return copy.deepcopy(cached[1])

    # Check Neon DB persistent cache
    if db is not None:
        try:
            row = db.query(CloudPricingCacheModel).filter(CloudPricingCacheModel.provider == provider).first()
            if row:
                fetched_at = row.fetched_at
                if fetched_at.tzinfo is None:
                    fetched_at = fetched_at.replace(tzinfo=timezone.utc)
                age_sec = (datetime.now(timezone.utc) - fetched_at).total_seconds()
                if age_sec < CACHE_TTL_SECONDS:
                    payload = json.loads(row.payload_json)
                    payload["skus"] = [tuple(item) for item in payload.get("skus", [])]
                    _MEMORY_CACHE[provider] = (now_ts, payload)
                    return copy.deepcopy(payload)
        except Exception:
            pass

    live_cfg = _fetch_live_for_provider(provider)
    now_iso = datetime.now(timezone.utc).isoformat()
    if live_cfg is not None:
        live_cfg["fetched_at"] = now_iso
        _MEMORY_CACHE[provider] = (now_ts, live_cfg)
        if db is not None:
            try:
                existing = db.query(CloudPricingCacheModel).filter(CloudPricingCacheModel.provider == provider).first()
                serialized = json.dumps(live_cfg)
                if existing:
                    existing.payload_json = serialized
                    existing.is_live = 1
                    existing.fetched_at = datetime.now(timezone.utc)
                else:
                    db.add(
                        CloudPricingCacheModel(
                            provider=provider,
                            payload_json=serialized,
                            is_live=1,
                            fetched_at=datetime.now(timezone.utc),
                        )
                    )
                db.commit()
            except Exception:
                db.rollback()
        return copy.deepcopy(live_cfg)

    fallback = copy.deepcopy(VERIFIED_PROVIDER_CATALOG.get(provider, VERIFIED_PROVIDER_CATALOG["aws"]))
    fallback["fetched_at"] = now_iso
    # Cache static catalog for a short period so adding optional keys or recovering network retries within 5 mins
    _MEMORY_CACHE[provider] = (now_ts - CACHE_TTL_SECONDS + 300, fallback)
    return fallback
