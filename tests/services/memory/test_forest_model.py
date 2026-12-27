"""Knowledge forest persistence tests. No learner workspace or model is needed."""

from __future__ import annotations

from copy import deepcopy

import pytest

from deeptutor.services.memory import forest as service
from deeptutor.services.memory import forest_model as model


@pytest.fixture
def forest(tmp_path, monkeypatch):
    monkeypatch.setattr(model, "memory_root", lambda: tmp_path / "memory")
    return model.read()


def run(state, action, **params):
    return model.apply(state, {"action": action, **params})


def create(state, name, parent=None, **params):
    key = run(state, "create_node", parent_id=parent, name=name, **params)
    return model.find(state["nodes"], key)


def activity(state, node, origin="session:1", note="讨论过一致收敛"):
    source = dict(at=1794500000, origin=origin, source="学习对话", message_id="m1")
    run(state, "record_activity", node_id=node["id"], source=source, note=note)


def test_self_report_is_undated_and_initial_read_has_no_side_effect(forest):
    assert not model.database().exists()
    assert forest["settings"]["personal"] is False
    assert forest["settings"]["auto"] is False
    tree = create(forest, "数学分析", region="基础数学", self_report="已学习两学期")
    create(forest, "级数", tree["id"], self_report="熟悉幂级数")
    assert not forest["activities"]
    assert all("at" not in n for n in forest["nodes"])
    model.save(forest)
    assert model.read() == forest
    assert forest["revision"] == 1


def test_relocating_branch_inherits_region_and_preserves_descendants(forest):
    tree = create(forest, "分析", region="数学")
    applied = create(forest, "图像处理", region="计算机科学")
    parent = create(forest, "傅里叶分析", tree["id"])
    leaf = create(forest, "频域滤波", parent["id"])
    run(forest, "update_node", id=parent["id"], name="频域方法", parent_id=applied["id"])
    assert leaf["region"] == parent["region"] == applied["region"]
    assert leaf["parent_id"] == parent["id"]
    assert parent["name"] == "频域方法"
    run(forest, "update_node", id=parent["id"], parent_id=None, region="应用数学")
    assert leaf["region"] == "应用数学"
    assert parent["parent_id"] is None


def test_tree_cannot_be_its_own_descendant_even_through_shared_topic(forest):
    tree = create(forest, "拓扑学")
    child = create(forest, "紧致性", tree["id"])
    with pytest.raises(ValueError):
        run(forest, "update_node", id=tree["id"], parent_id=child["id"])
    with pytest.raises(ValueError):
        create(forest, "拓扑学", child["id"], topic_id=tree["topic_id"])
    with pytest.raises(ValueError):
        create(forest, "其他", "missing")
    assert len(forest["nodes"]) == 2


@pytest.mark.asyncio
async def test_failed_branch_move_does_not_leak_partial_changes_to_storage(forest):
    tree = create(forest, "拓扑学", region="数学")
    child = create(forest, "紧致性", tree["id"])
    target = create(forest, "紧致性", topic_id=child["topic_id"], region="其他")
    model.save(forest)
    with pytest.raises(ValueError):
        await service.operate(
            dict(
                revision=forest["revision"],
                action="update_node",
                id=tree["id"],
                parent_id=target["id"],
                name="不可保存",
            )
        )
    assert model.read() == forest


def test_one_topic_shares_background_and_deduplicates_activities_by_source(forest):
    a = create(forest, "拓扑学")
    b = create(forest, "数学分析")
    first = create(forest, "紧致性", a["id"], self_report="学过开覆盖")
    second = create(forest, "紧致性", b["id"], topic_id=first["topic_id"])
    assert second["id"] != first["id"]
    assert second["self_report"] == first["self_report"]
    run(forest, "update_node", id=second["id"], self_report="了解有限子覆盖")
    assert first["self_report"] == second["self_report"] == "了解有限子覆盖"
    activity(forest, first)
    activity(forest, second)
    assert len(forest["activities"]) == 1
    record = forest["activities"][0]
    run(forest, "update_activity", id=record["id"], note="本人更正")
    activity(forest, second)
    assert record["note"] == "本人更正"
    assert record["at"] == 1794500000
    assert "origin" not in model.public(forest)["activities"][0]
    run(forest, "delete_node", id=first["id"])
    assert forest["activities"] == [record]
    run(forest, "delete_node", id=second["id"])
    assert forest["activities"] == []


def test_merge_and_split_keep_positions_and_do_not_clone_study_history(forest):
    first = create(forest, "热传导方程", self_report="学过分离变量法")
    second = create(forest, "热方程", self_report="熟悉热核")
    activity(forest, first, "a")
    activity(forest, second, "b")
    target = second["topic_id"]
    run(forest, "merge", id=first["id"], target_id=second["id"])
    assert len(forest["nodes"]) == 2
    assert second["topic_id"] == first["topic_id"] == target
    assert set(first["self_report"].splitlines()) == {"熟悉热核", "学过分离变量法"}
    assert [a["topic_id"] for a in forest["activities"]] == [target, target]
    run(forest, "split", id=first["id"])
    assert first["topic_id"] != target
    assert first["self_report"] == ""
    assert all(a["topic_id"] == target for a in forest["activities"])
    with pytest.raises(ValueError):
        run(forest, "split", id=first["id"])


def test_deleting_a_branch_promotes_its_children_and_drops_only_incident_links(forest):
    root = create(forest, "方程")
    branch = create(forest, "热方程", root["id"])
    leaf = create(forest, "热核", branch["id"])
    other = create(forest, "高斯滤波")
    relation = dict(from_id=leaf["id"], to_id=other["id"], label="应用", detail="卷积")
    key = run(forest, "link", **relation)
    with pytest.raises(ValueError):
        run(forest, "link", **relation)
    run(forest, "link", from_id=branch["id"], to_id=other["id"], label="应用")
    run(forest, "delete_node", id=branch["id"])
    assert leaf["parent_id"] == root["id"]
    assert forest["relations"] == [{"id": key, **relation}]
    run(forest, "unlink", id=key)
    assert not forest["relations"]


@pytest.mark.asyncio
async def test_checkpoint_is_a_persistent_snapshot_independent_of_pending_edits(forest):
    node = create(forest, "分析", self_report="熟悉级数")
    activity(forest, node)
    key = run(forest, "update_profile", kind="preference", text="先讲例子")
    original = deepcopy({key: forest[key] for key in model.COLLECTIONS})
    model.checkpoint(forest)
    run(forest, "delete_node", id=node["id"])
    run(forest, "update_profile", id=key, kind="habit", text="按周复习")
    forest["processed"].append("session:1")
    model.save(forest)
    fresh = model.read()
    assert fresh["undo"] == original
    assert model.public(fresh)["can_undo"]
    assert "undo" not in model.public(fresh)
    result = await service.operate(dict(revision=fresh["revision"], action="undo"))
    assert not result["can_undo"]
    restored = model.read()
    assert all(restored[key] == original[key] for key in model.COLLECTIONS)


def test_stale_editor_cannot_overwrite_a_more_recent_commit(forest):
    stale = model.read()
    create(forest, "分析")
    model.save(forest)
    create(stale, "拓扑")
    with pytest.raises(model.Conflict):
        model.save(stale)
    assert model.read() == forest
    assert stale["revision"] == 0


def test_failed_command_cannot_modify_saved_background(forest):
    key = run(forest, "update_profile", kind="habit", text="按周复习")
    model.save(forest)
    with pytest.raises(ValueError):
        run(forest, "update_profile", kind="personal", text="按周复习")
    with pytest.raises(ValueError):
        run(forest, "update_profile", id=key, kind="unknown", text="未提交")
    assert model.read() == forest
    run(forest, "delete_profile", id=key)
    assert forest["profile"] == []
