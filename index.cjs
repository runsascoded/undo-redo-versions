'use strict';

// src/history.ts
function nextId(history) {
  return history.reduce((max, e) => Math.max(max, e.id), 0) + 1;
}
function nextMarker(history) {
  let max = 0;
  for (const e of history) {
    if (e.undoneAt !== null && e.undoneAt > max) max = e.undoneAt;
    if (e.abandonedAt !== null && e.abandonedAt > max) max = e.abandonedAt;
  }
  return max + 1;
}
function makeEvent(history, kind, snapshot, label) {
  return {
    id: nextId(history),
    ts: (/* @__PURE__ */ new Date()).toISOString(),
    kind,
    snapshot,
    undoneAt: null,
    abandonedAt: null,
    ...label !== void 0 ? { label } : {}
  };
}
var isActive = (e) => e.undoneAt === null && e.abandonedAt === null;
function createHistory(snapshot, kind = "origin", label) {
  return [makeEvent([], kind, snapshot, label)];
}
function topActiveEvent(history) {
  let top;
  for (const e of history) {
    if (isActive(e) && (top === void 0 || e.id > top.id)) top = e;
  }
  return top;
}
function currentSnapshot(history) {
  return topActiveEvent(history)?.snapshot;
}
function topRedoableEvent(history) {
  let top;
  let topMarker = -1;
  for (const e of history) {
    if (e.undoneAt !== null && e.abandonedAt === null && e.undoneAt > topMarker) {
      top = e;
      topMarker = e.undoneAt;
    }
  }
  return top;
}
function canUndo(history) {
  return history.filter(isActive).length >= 2;
}
function canRedo(history) {
  return topRedoableEvent(history) !== void 0;
}
function appendEvent(history, snapshot, kind = "edit", label) {
  const marker = nextMarker(history);
  const buried = history.map(
    (e) => e.undoneAt !== null && e.abandonedAt === null ? { ...e, abandonedAt: marker } : e
  );
  return [...buried, makeEvent(buried, kind, snapshot, label)];
}
function undo(history) {
  if (!canUndo(history)) return history;
  const top = topActiveEvent(history);
  if (top === void 0) return history;
  const marker = nextMarker(history);
  return history.map((e) => e.id === top.id ? { ...e, undoneAt: marker } : e);
}
function redo(history) {
  const target = topRedoableEvent(history);
  if (target === void 0) return history;
  return history.map((e) => e.id === target.id ? { ...e, undoneAt: null } : e);
}
function restoreTo(history, id, label) {
  const target = history.find((e) => e.id === id);
  if (target === void 0) return history;
  return appendEvent(history, target.snapshot, "restore", label ?? `Restored #${id}`);
}

exports.appendEvent = appendEvent;
exports.canRedo = canRedo;
exports.canUndo = canUndo;
exports.createHistory = createHistory;
exports.currentSnapshot = currentSnapshot;
exports.redo = redo;
exports.restoreTo = restoreTo;
exports.topActiveEvent = topActiveEvent;
exports.undo = undo;
//# sourceMappingURL=index.cjs.map
//# sourceMappingURL=index.cjs.map