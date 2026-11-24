from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

from . import DEFAULT_LICENSE_STATUS, MIN_CRAWL_DELAY_SECONDS, PipelineStage


@dataclass(frozen=True)
class StagedDocument:
    source_path: Path
    sha256_hash: str
    license_status: str = DEFAULT_LICENSE_STATUS
    auto_publish: bool = False  # Never auto-publish OCR-extracted content.


def compute_sha256(file_path: Path) -> str:
    digest = hashlib.sha256()
    with file_path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate_crawl_delay(delay_seconds: int) -> int:
    if delay_seconds < MIN_CRAWL_DELAY_SECONDS:
        raise ValueError(
            f"Crawl delay must be at least {MIN_CRAWL_DELAY_SECONDS} seconds (got {delay_seconds})."
        )
    return delay_seconds


def list_pipeline_stages() -> Sequence[str]:
    return [stage.value for stage in PipelineStage]
