"""Pharma-Helper offline document ingestion pipeline (Phase 7 scaffold)."""

from enum import Enum


class PipelineStage(str, Enum):
    COLLECT = "collect"
    DEDUPLICATE = "deduplicate"
    CLASSIFY = "classify"
    EXTRACT = "extract"
    OCR = "ocr"
    PARSE = "parse"
    STAGE = "stage"


DEFAULT_LICENSE_STATUS = "unknown"
MIN_CRAWL_DELAY_SECONDS = 5
USER_AGENT = "PharmaHelperBot/0.1 (+academic-review-only; respects-robots-txt)"
