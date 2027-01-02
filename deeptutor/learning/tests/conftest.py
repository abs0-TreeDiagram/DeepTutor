"""Card lifecycle tests use fixed synthetic questions without a model."""

from unittest.mock import AsyncMock

import pytest


@pytest.fixture(autouse=True)
def _stub_solver_for_existing_card_tests(request, monkeypatch):
    if request.path.stem in {
        "test_mastery_capacity_and_override",
        "test_mastery_mode",
        "test_mastery_pass_and_partial_completion",
        "test_mastery_state_integrity",
        "test_mastery_tools",
        "test_optional_projects",
        "test_visual_learning_workflow",
    }:
        monkeypatch.setattr("deeptutor.learning.quiz_review._solve", AsyncMock(return_value=None))
