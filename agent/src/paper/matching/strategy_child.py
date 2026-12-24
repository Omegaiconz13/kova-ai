"""Sandboxed entry point for the matching strategy child process."""

import os
import sys


def main(protocol_fd: int) -> None:
    from src.paper.matching.strategy_process import StrategyConnection, serve

    writer = os.fdopen(protocol_fd, "wb")
    connection = StrategyConnection(sys.stdin.buffer, writer)
    sys.stdout = sys.stderr
    serve(connection)


if __name__ == "__main__":
    main(sandbox_stdout_fd)  # noqa: F821 - supplied by the trusted bootstrap
