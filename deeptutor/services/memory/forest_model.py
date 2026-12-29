"""User-owned knowledge trees and their two independent kinds of evidence."""

from __future__ import annotations

from contextlib import closing
import copy
import json
import sqlite3
import uuid

from deeptutor.services.memory.paths import memory_root
from deeptutor.services.session.study_records import read_db
from deeptutor.utils.secret_files import ensure_private_directory, ensure_private_file

COLLECTIONS = ("nodes", "profile", "relations", "activities", "processed")
DEFAULTS = dict(background=True, preferences=True, personal=False, auto=False)


class Conflict(ValueError):
    pass


def database():
    return memory_root() / "forest.sqlite3"


def recall():
    # Avoid creating Python objects for the private interview, undo buffer,
    # pending proposals and past batches on every new learning message.
    with read_db(database()) as db:
        row = db.execute(
            "SELECT json_remove(content, '$.conversation', '$.pending', '$.batch', "
            "'$.processed', '$.undo', '$.interview_model') FROM forest WHERE id=1"
        ).fetchone()
    return json.loads(row[0]) if row else read()


def read():
    path = database()
    if path.exists():
        with read_db(path) as db:
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='forest'").fetchone():
                row = db.execute("SELECT content FROM forest WHERE id=1").fetchone()
                if row:
                    return json.loads(row[0])
    return dict(
        revision=0,
        settings=dict(DEFAULTS),
        conversation=[],
        pending=[],
        batch=[],
        undo=None,
        has_more=False,
        **{key: [] for key in COLLECTIONS},
    )


def save(state):
    path = database()
    ensure_private_directory(path.parent)
    with closing(sqlite3.connect(path)) as db, db:
        ensure_private_file(path)
        db.execute("BEGIN IMMEDIATE")
        db.execute(
            "CREATE TABLE IF NOT EXISTS forest (id INTEGER PRIMARY KEY, revision INT, content TEXT)"
        )
        current = db.execute("SELECT revision FROM forest WHERE id=1").fetchone()
        if (current[0] if current else 0) != state["revision"]:
            raise Conflict("记录已更新，请刷新后继续。")
        state["revision"] += 1
        db.execute(
            "INSERT OR REPLACE INTO forest VALUES(1,?,?)",
            (state["revision"], json.dumps(state, ensure_ascii=False)),
        )


def uid():
    return uuid.uuid4().hex


def clean(value, limit=2000, *, optional=False):
    if value is None and optional:
        return ""
    if not isinstance(value, str) or len(value) > limit or (not optional and not value.strip()):
        raise ValueError(f"请检查文字是否为空或超过 {limit} 字。")
    return value.strip()


def find(rows, key):
    for row in rows:
        if row["id"] == key:
            return row
    raise ValueError("找不到对应记录，请刷新后再试。")


def checkpoint(state):
    state["undo"] = {key: copy.deepcopy(state[key]) for key in COLLECTIONS}


def relocate(state, node, parent_id, region):
    by_id = {n["id"]: n for n in state["nodes"]}
    parent = by_id.get(parent_id)
    if parent_id is not None and not parent:
        raise ValueError("目标分支已不存在。")
    ancestor = parent
    above = set()
    while ancestor:
        if ancestor["id"] == node["id"]:
            raise ValueError("无法把分支移到自身下方。")
        above.add(ancestor["topic_id"])
        ancestor = by_id.get(ancestor["parent_id"])
    node["parent_id"] = parent_id
    node["region"] = parent["region"] if parent else clean(region, 100)
    todo = [node]
    while todo:
        current = todo.pop()
        if current["topic_id"] in above:
            raise ValueError("同一主题不能成为自己的上级。")
        for child in state["nodes"]:
            if child["parent_id"] == current["id"]:
                child["region"] = node["region"]
                todo.append(child)


def apply(state, cmd):
    action = cmd["action"]
    key = cmd.get("id")
    nodes = state["nodes"]
    profile = state["profile"]
    links = state["relations"]
    activities = state["activities"]
    if action == "create_node":
        same = next((n for n in nodes if n["topic_id"] == cmd.get("topic_id")), None)
        if cmd.get("topic_id") and not same:
            raise ValueError("关联的主题不存在。")
        node = dict(
            id=uid(),
            name=clean(cmd.get("name"), 200),
            parent_id=None,
            topic_id=same["topic_id"] if same else uid(),
            self_report=same["self_report"]
            if same
            else clean(cmd.get("self_report"), optional=True),
            summary=same["summary"] if same else "",
        )
        relocate(state, node, cmd.get("parent_id"), cmd.get("region") or "其他")
        nodes.append(node)
        return node["id"]
    if action in ("update_node", "delete_node", "merge", "split"):
        node = find(nodes, key)
        topic = node["topic_id"]
        others = [n for n in nodes if n["topic_id"] == topic and n is not node]
        if action == "update_node":
            node["name"] = clean(cmd.get("name", node["name"]), 200)
            relocate(
                state,
                node,
                cmd.get("parent_id", node["parent_id"]),
                cmd.get("region", node["region"]),
            )
            if "self_report" in cmd:
                for item in [node, *others]:
                    item["self_report"] = clean(cmd["self_report"], optional=True)
        elif action == "delete_node":
            nodes.remove(node)
            for child in nodes:
                if child["parent_id"] == key:
                    child["parent_id"] = node["parent_id"]
            links[:] = [r for r in links if key not in (r["from_id"], r["to_id"])]
            if not others:
                activities[:] = [a for a in activities if a["topic_id"] != topic]
        elif action == "split":
            if not others:
                raise ValueError("该主题只有一个位置。")
            node.update(topic_id=uid(), self_report="", summary="")
        else:
            target = find(nodes, cmd.get("target_id"))
            target_topic = target["topic_id"]
            if topic == target_topic:
                raise ValueError("两处已共享同一主题。")
            report = "\n".join(
                dict.fromkeys(s for s in (target["self_report"], node["self_report"]) if s)
            )
            for n in nodes:
                if n["topic_id"] in (topic, target_topic):
                    n.update(topic_id=target_topic, self_report=report)
            for n in nodes:
                if n["topic_id"] == target_topic:
                    relocate(state, n, n["parent_id"], n["region"])
            for a in activities:
                if a["topic_id"] == topic:
                    a["topic_id"] = target_topic
    elif action == "link":
        left, right = (find(nodes, cmd.get(k))["id"] for k in ("from_id", "to_id"))
        label = clean(cmd.get("label"), 120)
        if left == right or any(
            (r["from_id"], r["to_id"], r["label"]) == (left, right, label) for r in links
        ):
            raise ValueError("请选择不同节点并避免重复联系。")
        links.append(
            dict(
                id=uid(),
                from_id=left,
                to_id=right,
                label=label,
                detail=clean(cmd.get("detail"), optional=True),
            )
        )
        return links[-1]["id"]
    elif action == "unlink":
        links.remove(find(links, key))
    elif action == "update_profile":
        if cmd.get("kind") not in ("habit", "personal", "preference"):
            raise ValueError("未知的背景类别。")
        text = clean(cmd.get("text"))
        if any(p["text"] == text and p["id"] != key for p in profile):
            raise ValueError("该项已记录。")
        entry = find(profile, key) if key else {"id": uid()}
        entry.update(kind=cmd["kind"], text=text)
        if not key:
            profile.append(entry)
        return entry["id"]
    elif action == "delete_profile":
        profile.remove(find(profile, key))
    elif action == "update_activity":
        find(activities, key)["note"] = clean(cmd.get("note"))
    elif action == "delete_activity":
        activities.remove(find(activities, key))
    elif action == "record_activity":
        node = find(nodes, cmd.get("node_id"))
        source = cmd["source"]
        if not any(
            a["topic_id"] == node["topic_id"] and a["origin"] == source["origin"]
            for a in activities
        ):
            activities.append(
                dict(id=uid(), topic_id=node["topic_id"], note=clean(cmd.get("note")), **source)
            )
    else:
        raise ValueError("未知操作。")
    return key


def public(state):
    result = {
        key: state[key]
        for key in (
            "revision",
            "settings",
            "profile",
            "nodes",
            "relations",
            "conversation",
            "has_more",
        )
    }
    result["activities"] = [
        {k: v for k, v in item.items() if k not in ("origin", "signature")}
        for item in state["activities"]
    ]
    result["draft"] = [
        {
            **item["preview"],
            "value": next(
                (
                    item["command"][key]
                    for key in ("text", "self_report", "note", "detail")
                    if key in item["command"]
                ),
                "",
            ),
        }
        for item in state["pending"]
    ] or None
    result["follow_up"] = state.get("follow_up")
    result["interview_model"] = state.get("interview_model")
    result["maintenance"] = dict(
        **state.get("maintenance", {}),
        processed=len(state["processed"]),
        queued=len(state["batch"]),
        verified_at=state.get("verified_at"),
    )
    result["can_undo"] = bool(state["undo"])
    return result
