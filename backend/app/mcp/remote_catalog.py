"""
Aegis — Remote connector catalog sync

Mirrors the public connector catalog published on aegisaistudio.online into
the local RemoteConnector table, which app/mcp/catalog.py folds into the
Connectors panel. Every connector is free — there is no account, plan, or
sign-in involved. The catalog is read anonymously (Supabase publishable
key; Row Level Security on the `connectors` table allows public reads).

Best-effort by design: offline or a network hiccup just leaves the existing
local cache in place and never raises into the caller.
"""

import json
import logging
from datetime import datetime

import httpx
from sqlalchemy.orm import Session

from app.db.models import MCPServer, RemoteConnector

logger = logging.getLogger(__name__)

# Not secrets — a publishable (anon) key is meant to ship in client code.
# Plain constants rather than .env because .env isn't bundled into a
# packaged build (see main.py).
SUPABASE_URL = "https://pkmjkbiwafpqumjrsvfl.supabase.co"
SUPABASE_ANON_KEY = "sb_publishable_X-Xt1m5sMJf_h3VJts6tnQ_Yj9dhyzo"


async def fetch_full_catalog() -> list[dict]:
    """Reads every active row of the public `connectors` table (no sign-in needed)."""
    async with httpx.AsyncClient(timeout=15.0) as client:
        res = await client.get(
            f"{SUPABASE_URL}/rest/v1/connectors",
            params={"is_active": "eq.true", "select": "*"},
            headers={"apikey": SUPABASE_ANON_KEY},
        )
        res.raise_for_status()
        return res.json()


async def sync_remote_catalog(db: Session) -> None:
    """
    Upserts the whole public catalog into RemoteConnector. A version bump on a
    connector that is currently connected sets needs_reconnect instead of
    rewriting a live server's config; a connector removed upstream is dropped
    locally unless it is still connected. Never raises; always closes `db`.
    """
    try:
        catalog_rows = await fetch_full_catalog()

        seen_ids = set()
        for remote in catalog_rows:
            connector_id = remote["id"]
            seen_ids.add(connector_id)
            incoming_version = remote.get("version", 1)

            existing = db.query(RemoteConnector).filter(RemoteConnector.id == connector_id).first()
            is_connected = db.query(MCPServer).filter(
                MCPServer.name == connector_id, MCPServer.status == "connected"
            ).first() is not None

            if existing and incoming_version > existing.version and is_connected:
                existing.needs_reconnect = True
                existing.version = incoming_version
                existing.synced_at = datetime.utcnow()
                continue

            fields = dict(
                display_name=remote["display_name"],
                category=remote["category"],
                description=remote["description"],
                icon=remote["icon"],
                auth_type=remote["auth_type"],
                command_json=json.dumps(remote.get("command")) if remote.get("command") else None,
                env_schema_json=json.dumps(remote.get("env_schema") or []),
                input_schema_json=json.dumps(remote.get("input_schema") or []),
                oauth_service=remote.get("oauth_service"),
                setup_guide=remote.get("setup_guide") or "",
                version=incoming_version,
                synced_at=datetime.utcnow(),
            )
            if existing:
                for key, value in fields.items():
                    setattr(existing, key, value)
            else:
                db.add(RemoteConnector(id=connector_id, needs_reconnect=False, **fields))

        if seen_ids:
            for rc in db.query(RemoteConnector).filter(~RemoteConnector.id.in_(seen_ids)).all():
                still_connected = db.query(MCPServer).filter(
                    MCPServer.name == rc.id, MCPServer.status == "connected"
                ).first() is not None
                if not still_connected:
                    db.delete(rc)

        db.commit()
    except Exception as e:
        logger.info(f"Connector catalog sync skipped (likely offline): {e}")
    finally:
        db.close()
