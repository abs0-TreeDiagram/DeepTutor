"""Keep previously deterministic card workflows offline."""

from unittest.mock import AsyncMock

import pytest


@pytest.fixture(autouse=True)
def _stub_solver_for_existing_card_tests(request, monkeypatch):
    # These suites exercise other gates (including the real source verifier).
    # Dedicated review tests stub only the provider and run the solver itself.
    if request.path.stem in {
        "test_mastery_capability",
        "test_mastery_choice_shuffle",
        "test_mastery_concept_card_contract",
        "test_mastery_group_delivery",
        "test_mastery_question_groups",
        "test_mastery_quiz_string_options",
        "test_mastery_quiz_verification",
        "test_mastery_visual_hint_contract",
    }:
        monkeypatch.setattr("deeptutor.learning.quiz_review._solve", AsyncMock(return_value=None))
