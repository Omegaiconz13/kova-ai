"""Quant Trading Vault ingestion, translation, and validation.

The vault (https://github.com/brainbrick-trades/The-Quant-Trading-Vault, MIT)
is a collection of markdown strategy specifications. This package turns the
pinned vault into a compact, searchable catalog and ports the bar-based
strategies into kova-ai ``SignalEngine`` implementations.
"""

from __future__ import annotations

__all__ = ["__version__"]

__version__ = "1.0.0"
