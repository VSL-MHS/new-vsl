# Suite-wide fixture: the semantic planner (services/semantic_planner.py) makes
# ONE extra Gemini call for a "complex" question. Many older tests drive
# db_query_service with a fake Gemini that tells calls apart by sniffing the
# prompt and/or counts them, so an extra planner call would change what those
# tests are measuring (the planner itself fails open - see its docstring - but
# call-counting assertions can't know that). Those tests exercise the
# pre-planner pipeline, so the planner is switched off for them by default.
#
# Tests of the planner turn it on explicitly, per test:
#     monkeypatch.setattr(semantic_planner, "SEMANTIC_PLANNER_MODE", "auto")

import pytest

from services import semantic_planner


@pytest.fixture(autouse=True)
def _semantic_planner_off_by_default(monkeypatch):
    monkeypatch.setattr(semantic_planner, "SEMANTIC_PLANNER_MODE", "off")
    semantic_planner.clear_plan_cache()
    yield
    semantic_planner.clear_plan_cache()
