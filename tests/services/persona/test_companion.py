"""A resident voice does not hand a turn or private configuration to a partner."""

from types import SimpleNamespace

from fastapi import HTTPException
import pytest

from deeptutor.api.routers import personas
from deeptutor.services.persona import companion


@pytest.fixture
def roster(tmp_path, monkeypatch):
    profiles = {
        "ada": SimpleNamespace(name="Ada", description="Mathematician"),
        "ben": SimpleNamespace(name="Ben", description="Editor"),
        "hidden": SimpleNamespace(name="Hidden", description="Unavailable"),
    }
    manager = SimpleNamespace(partner_exists=profiles.__contains__, load_config=profiles.get)
    monkeypatch.setattr(companion, "_file", lambda: tmp_path / "companion.json")
    monkeypatch.setattr("deeptutor.modules.catalog.module_enabled", lambda name: name == "partners")
    monkeypatch.setattr("deeptutor.services.partners.get_partner_manager", lambda: manager)
    monkeypatch.setattr("deeptutor.multi_user.partner_access.can_use_partner", lambda p: p != "hidden")
    monkeypatch.setattr("deeptutor.multi_user.partner_access.can_manage_partner", lambda p: p == "ada")
    monkeypatch.setattr("deeptutor.services.partners.workspace.read_soul", lambda p: f"voice-{p}")
    return profiles


def test_companion_inheritance_session_override_and_private_agreement(roster):
    assert companion.companion_prompt() == ""
    assert personas.read_companion() == {"selection": ""}
    assert not companion._file().exists()
    personas.update_companion(personas.CompanionRequest(selection="@partner:ada", agreement="No jokes"))
    assert personas.read_companion() == {"selection": "@partner:ada"}
    assert personas.read_companion(details=True)["agreement"] == "No jokes"
    prompt = companion.companion_prompt()
    assert all(word in prompt for word in ("Ada", "Mathematician", "voice-ada", "No jokes"))
    assert companion.companion_prompt("@none") == ""
    assert "Dito" in companion.companion_prompt("@dito")
    assert "No jokes" not in companion.companion_prompt("@dito")
    assert "No jokes" not in companion.companion_prompt("@partner:ben")
    assert companion.companion_prompt() == prompt
    companion.set_companion("@partner:ben")
    assert "Editor" in companion.companion_prompt()
    assert "voice-ben" not in companion.companion_prompt()
    assert companion.get_companion()["agreement"] == ""
    assert companion.companion_prompt("@partner:ada") == prompt
    assert companion.set_companion("@partner:ada")["agreement"] == "No jokes"
    companion.set_companion("@partner:ada", "")
    assert "No jokes" not in companion.companion_prompt()
    companion.set_companion("")
    assert companion.companion_prompt() == ""


@pytest.mark.parametrize("value", ["@partner:hidden", "@partner:../ada", "@partner:missing", "ada"])
def test_illegal_choices_cannot_load_a_profile_or_replace_the_default(roster, value):
    companion.set_companion("@dito")
    with pytest.raises(HTTPException) as error:
        personas.update_companion(personas.CompanionRequest(selection=value))
    assert error.value.status_code == 400
    assert companion.companion_prompt(value) == ""
    assert "Dito" in companion.companion_prompt()


def test_disabled_or_deleted_profile_stops_use_immediately(roster, monkeypatch):
    companion.set_companion("@partner:ada", "No jokes")
    with monkeypatch.context() as scoped:
        scoped.setattr("deeptutor.modules.catalog.module_enabled", lambda _: False)
        assert companion.companion_prompt() == ""
    roster["ada"].name = "Augusta"
    assert "Augusta" in companion.companion_prompt()
    del roster["ada"]
    assert companion.get_companion() == {"selection": "", "agreement": ""}
    assert companion.companion_prompt() == ""


def test_accounts_do_not_share_companion_settings(roster, tmp_path, monkeypatch):
    companion.set_companion("@partner:ada", "No jokes")
    monkeypatch.setattr(companion, "_file", lambda: tmp_path / "other" / "companion.json")
    assert companion.companion_prompt() == ""
    assert "No jokes" not in companion.companion_prompt("@partner:ada")
