"""Local-only API for read-only connection instances and plugin discovery."""

from __future__ import annotations

import json
from dataclasses import replace
from typing import Any

from fastapi import Depends, FastAPI, HTTPException
from pydantic import BaseModel, Field

from src.api.security import require_auth, require_settings_write_auth
from src.portfolio.compatibility import profile_compatibility
from src.portfolio.config import PortfolioSettingsStore
from src.trading.accounts import AccountListUnavailable, choose_account, connection_accounts
from src.trading.connections import (
    ConnectionStore,
    credential_fields,
    readonly_profile_catalog,
)
from src.trading.local_plugins import plugin_root
from src.trading.profiles import profile_by_id
from src.trading.service import _ibkr_config, _sdk_config, _sdk_module, check_connection

_ConnectionStore = ConnectionStore


def _raw_connection_rows(store: ConnectionStore) -> list[Any]:
    if not store.path.exists():
        return []
    try:
        payload = json.loads(store.path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"invalid local connection registry: {exc}") from exc
    rows = payload.get("connections", []) if isinstance(payload, dict) else []
    if not isinstance(rows, list):
        raise ValueError("invalid local connection registry: connections must be a list")
    return rows


class _ConnectionRowStore:
    def __init__(self, store: ConnectionStore, connection: Any) -> None:
        self.credentials = store.credentials
        self._connection = connection

    def list(self) -> list[Any]:
        return [self._connection]


class _RawConnectionRow:
    def __init__(self, raw: Any) -> None:
        self._raw = raw

    def to_dict(self) -> Any:
        return self._raw


def _connection_row_sort_key(raw: Any) -> tuple[str, str]:
    if not isinstance(raw, dict):
        return ("", "")
    return (
        str(raw.get("created_at") or ""),
        str(raw.get("id") or "").strip().lower(),
    )


def _write_connection_rows(store: ConnectionStore, rows: list[Any]) -> None:
    ordered = sorted(rows, key=_connection_row_sort_key)
    store._write([_RawConnectionRow(row) for row in ordered])


def _public_connection_row(store: ConnectionStore, connection: Any) -> dict[str, Any]:
    return _ConnectionStore.public_list(_ConnectionRowStore(store, connection))[0]


def _degraded_connection_row(raw: Any, error: ValueError) -> dict[str, Any]:
    row = raw if isinstance(raw, dict) else {}
    connection_id = str(row.get("id") or "").strip().lower()
    profile_id = str(row.get("profile_id") or "").strip().lower()
    endpoint = row.get("endpoint")
    return {
        "id": connection_id,
        "profile_id": profile_id,
        "label": str(row.get("label") or profile_id or connection_id or "Unavailable connection"),
        "credential_ref": str(row.get("credential_ref") or ""),
        "created_at": str(row.get("created_at") or ""),
        "account_ref": str(row.get("account_ref") or ""),
        "endpoint": endpoint if isinstance(endpoint, dict) else None,
        "connector": "",
        "environment": "",
        "transport": "",
        "readonly": True,
        "portfolio_eligible": False,
        "capabilities": [],
        "supports_reconnect": False,
        "account_selection_required": False,
        "credential_fields": [],
        "credential_status": {},
        "credentials_configured": False,
        "onboarding": None,
        "error": str(error),
    }


def _connection_compatibility(profile_id: str) -> dict[str, Any]:
    try:
        return profile_compatibility(profile_by_id(profile_id))
    except ValueError:
        return {
            "level": "experimental",
            "contract_version": 1,
            "asset_scope": "declared_by_connector",
            "note": "This stored connection could not be resolved.",
        }


def _connection_rows(store: ConnectionStore) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for raw in _raw_connection_rows(store):
        try:
            connection = _ConnectionStore._parse(raw)
        except ValueError as exc:
            rows.append(_degraded_connection_row(raw, exc))
            continue
        try:
            rows.append(_public_connection_row(store, connection))
        except ValueError as exc:
            rows.append(_degraded_connection_row(raw, exc))
    return rows


def _connection_row_index(rows: list[Any], connection_id: str) -> int:
    target = str(connection_id or "").strip().lower()
    if not target:
        raise ValueError("unknown local connection: ?")
    for position, raw in enumerate(rows):
        if isinstance(raw, dict) and str(raw.get("id") or "").strip().lower() == target:
            return position
    raise ValueError(f"unknown local connection: {target}")


def _get_connection(store: ConnectionStore, connection_id: str) -> Any:
    rows = _raw_connection_rows(store)
    index = _connection_row_index(rows, connection_id)
    return _ConnectionStore._parse(rows[index])


def _load_connection_row(
    store: ConnectionStore, connection_id: str
) -> tuple[list[Any], int, Any]:
    rows = _raw_connection_rows(store)
    index = _connection_row_index(rows, connection_id)
    return rows, index, _ConnectionStore._parse(rows[index])


def _delete_connection_row(store: ConnectionStore, connection_id: str) -> None:
    target = str(connection_id or "").strip().lower()
    if not target:
        raise ValueError("unknown local connection: ?")
    rows = _raw_connection_rows(store)
    index = next(
        (
            position
            for position, raw in enumerate(rows)
            if isinstance(raw, dict) and str(raw.get("id") or "").strip().lower() == target
        ),
        None,
    )
    if index is None:
        raise ValueError(f"unknown local connection: {target}")
    raw = rows[index]
    try:
        connection = _ConnectionStore._parse(raw)
    except ValueError:
        connection = None
    if connection is not None:
        fields = credential_fields(connection.profile_id)
        store.credentials.delete(connection.id, fields)
    else:
        profile_id = str(raw.get("profile_id") or "").strip().lower() if isinstance(raw, dict) else ""
        if profile_id:
            try:
                fields = credential_fields(profile_id)
            except ValueError:
                fields = ()
            if fields:
                store.credentials.delete(target, fields)
    remaining = rows[:index] + rows[index + 1:]
    store._write([_RawConnectionRow(row) for row in remaining])


class ConnectionRequest(BaseModel):
    """Payload creating or renaming a read-only connection instance."""

    id: str = Field(min_length=1, max_length=80)
    profile_id: str = Field(min_length=1, max_length=80)
    label: str = Field(min_length=1, max_length=80)


class AccountSelectionRequest(BaseModel):
    """Payload selecting the broker account a connection reads; empty clears it."""

    account_ref: str = Field("", max_length=128)


class CredentialRequest(BaseModel):
    """Payload carrying credential values for one connection instance."""

    values: dict[str, str] = Field(default_factory=dict)


class SocketEndpointRequest(BaseModel):
    """Host and socket port for a broker gateway; never broker credentials."""

    model_config = {"extra": "forbid"}
    host: str = Field(min_length=1, max_length=253)
    port: int = Field(strict=True, ge=1, le=65535)


def register_connection_routes(app: FastAPI) -> None:
    """Register the auth-gated read-only connection endpoints.

    Every route is read-only with respect to the broker: the API exposes
    connection metadata, credential presence, and a connectivity check, and
    never reaches an order path.

    Args:
        app: FastAPI application the routes are attached to.
    """

    def store() -> ConnectionStore:
        return ConnectionStore()

    @app.get("/api/connections", dependencies=[Depends(require_auth)])
    def list_connections():
        """List connection instances, eligible profiles, and the plugin root."""
        connections = [
            {
                **row,
                "portfolio_compatibility": _connection_compatibility(row["profile_id"]),
            }
            for row in _connection_rows(store())
        ]
        for row in connections:
            try:
                if row["connector"] == "ibkr" and row["transport"] == "local_tws":
                    config = _ibkr_config(profile_by_id(row["profile_id"]), {"connection_id": row["id"]})
                elif row["connector"] == "futu" and row["transport"] == "broker_sdk":
                    config = _sdk_config(profile_by_id(row["profile_id"]), _sdk_module("futu"), {"connection_id": row["id"]})
                else:
                    continue
            except (ValueError, TypeError, RuntimeError) as exc:
                row["endpoint_error"] = str(exc)
                continue
            row["effective_endpoint"] = {"host": config.host, "port": config.port}
        profiles = []
        for row in readonly_profile_catalog():
            if row.get("invalid_plugin"):
                profiles.append(row)
            else:
                profiles.append(
                    {
                        **row,
                        "portfolio_compatibility": profile_compatibility(profile_by_id(row["id"])),
                    }
                )
        return {
            "status": "ok",
            "connections": connections,
            "profiles": profiles,
            "plugin_directory": str(plugin_root()),
        }

    @app.post(
        "/api/connections",
        dependencies=[Depends(require_settings_write_auth)],
    )
    def create_connection(payload: ConnectionRequest):
        """Create one connection instance from an eligible read-only profile."""
        try:
            instance = store()
            created = _ConnectionStore._parse(
                {
                    "id": payload.id,
                    "profile_id": payload.profile_id,
                    "label": payload.label,
                }
            )
            rows = _raw_connection_rows(instance)
            if any(
                isinstance(raw, dict)
                and str(raw.get("id") or "").strip().lower() == created.id
                for raw in rows
            ):
                raise ValueError(f"local connection already exists: {created.id}")
            _write_connection_rows(instance, [*rows, created.to_dict()])
            return {"status": "ok", "connection": created.to_dict()}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.put(
        "/api/connections/{connection_id}",
        dependencies=[Depends(require_settings_write_auth)],
    )
    def update_connection(connection_id: str, payload: ConnectionRequest):
        """Rename a connection instance; its id and profile are immutable."""
        if payload.id.strip().lower() != connection_id.strip().lower():
            raise HTTPException(status_code=400, detail="connection id cannot be changed")
        try:
            instance = store()
            rows, index, current = _load_connection_row(instance, connection_id)
            if payload.profile_id.strip().lower() != current.profile_id:
                raise ValueError("connection profile cannot be changed")
            # replace() keeps every field the rename does not name, including
            # the selected account.
            updated = _ConnectionStore._parse(
                replace(current, label=payload.label).to_dict()
            )
            rows[index] = updated.to_dict()
            _write_connection_rows(instance, rows)
            return {"status": "ok", "connection": updated.to_dict()}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.put(
        "/api/connections/{connection_id}/endpoint",
        dependencies=[Depends(require_settings_write_auth)],
    )
    def save_connection_endpoint(connection_id: str, payload: SocketEndpointRequest):
        """Save a connection's socket address without contacting the broker."""
        try:
            instance = store()
            rows, index, current = _load_connection_row(instance, connection_id)
            updated = _ConnectionStore._parse(
                replace(current, endpoint=payload.model_dump()).to_dict()
            )
            rows[index] = updated.to_dict()
            _write_connection_rows(instance, rows)
            return {"status": "ok", "connection": updated.to_dict()}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get(
        "/api/connections/{connection_id}/accounts",
        dependencies=[Depends(require_auth)],
    )
    def list_connection_accounts(connection_id: str):
        """List the broker accounts a connection's login can reach."""
        try:
            connection = _get_connection(store(), connection_id)
            accounts = connection_accounts(connection)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except AccountListUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        return {
            "status": "ok",
            "connection_id": connection.id,
            "account_ref": connection.account_ref,
            "accounts": accounts,
        }

    @app.put(
        "/api/connections/{connection_id}/account",
        dependencies=[Depends(require_settings_write_auth)],
    )
    def select_connection_account(connection_id: str, payload: AccountSelectionRequest):
        """Scope a connection's reads to one account from the broker's own list."""
        account_ref = payload.account_ref.strip()
        try:
            instance = store()
            rows, index, connection = _load_connection_row(instance, connection_id)
            if account_ref:
                choose_account(connection_accounts(connection), account_ref)
            updated = _ConnectionStore._parse(
                replace(connection, account_ref=account_ref).to_dict()
            )
            rows[index] = updated.to_dict()
            _write_connection_rows(instance, rows)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except AccountListUnavailable as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        return {"status": "ok", "connection": updated.to_dict()}

    @app.post(
        "/api/connections/{connection_id}/credentials",
        dependencies=[Depends(require_settings_write_auth)],
    )
    def save_connection_credentials(connection_id: str, payload: CredentialRequest):
        """Store credentials in the OS vault and return presence flags only."""
        try:
            instance = store()
            connection = _get_connection(instance, connection_id)
            allowed = set(credential_fields(connection.profile_id))
            if not set(payload.values).issubset(allowed):
                raise ValueError("credential payload contains fields not declared by the connector")
            instance.credentials.save(connection.id, payload.values)
            return {
                "status": "ok",
                "credential_status": instance.credentials.status(
                    connection.id,
                    allowed,
                ),
            }
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @app.post(
        "/api/connections/{connection_id}/check",
        dependencies=[Depends(require_auth)],
    )
    def check_local_connection(connection_id: str):
        """Run the connector's read-only status check for one connection."""
        try:
            connection = _get_connection(store(), connection_id)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        try:
            report = check_connection(
                connection.profile_id,
                connection_id=connection.id,
            )
            return {
                "status": "ok",
                "connection_id": connection.id,
                "report": report,
            }
        except (RuntimeError, ValueError) as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @app.delete(
        "/api/connections/{connection_id}",
        dependencies=[Depends(require_settings_write_auth)],
    )
    def delete_connection(connection_id: str):
        """Delete a connection and its secrets once no portfolio source uses it."""
        try:
            selected = {source.connection_id for source in PortfolioSettingsStore().load().sources}
            if connection_id.strip().lower() in selected:
                raise HTTPException(status_code=400, detail={
                    "code": "connection_in_use",
                    "message": "remove this connection from the portfolio before deleting it",
                })
            _delete_connection_row(store(), connection_id)
            return {"status": "ok", "deleted": connection_id}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc
