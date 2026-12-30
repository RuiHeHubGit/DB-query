/* layout-split.js — 侧栏宽度 / 编辑器与结果区高度的可拖拽分隔条 */
(function () {
  'use strict';

  var KEYS = { sidebar: 'dbq.v2.sidebarWidth', editor: 'dbq.v2.editorHeight' };
  var LIMITS = { sidebarMin: 210, sidebarMax: 560, editorMin: 190, resultsMin: 150 };
  var DEFAULT_SIDEBAR = 292;
  var saveTimer = 0;

  function getStore() {
    return (window.xtool && xtool.storage) || null;
  }
  function normalize(v) {
    var n = Number(v);
    return isFinite(n) && n > 0 ? n : null;
  }
  function localRead(key) {
    try { return normalize(JSON.parse(localStorage.getItem(key))); } catch (e) { return null; }
  }
  function readNumber(key) {
    var store = getStore();
    if (store && typeof store.get === 'function') {
      return Promise.resolve(store.get(key)).then(function (v) {
        return normalize(v) || (store.getAll ? Promise.resolve(store.getAll()).then(function (all) {
          return normalize(all && all.values ? all.values[key] : null);
        }).catch(function () { return null; }) : null) || localRead(key);
      }).catch(function () { return localRead(key); });
    }
    return Promise.resolve(localRead(key));
  }
  function writeNumber(key, value) {
    clearTimeout(saveTimer);
    var pending = value;
    saveTimer = setTimeout(function () {
      var store = getStore();
      if (store && typeof store.set === 'function') {
        Promise.resolve(store.set(key, pending)).catch(function () { localWrite(key, pending); });
      } else {
        localWrite(key, pending);
      }
    }, 220);
  }
  function localWrite(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function applySidebar(w) {
    document.documentElement.style.setProperty('--sidebar-w', Math.round(w) + 'px');
  }
  function applyEditor(h, card) {
    card.style.flex = '0 0 ' + Math.round(h) + 'px';
  }

  function drag(handle, onMove, onEnd) {
    handle.addEventListener('pointerdown', function (event) {
      if (event.button !== 0) return;
      event.preventDefault();
      try { handle.setPointerCapture(event.pointerId); } catch (e) { /* ignore */ }
      handle.classList.add('dragging');
      document.body.classList.add('is-resizing', handle.dataset.axis === 'x' ? 'resize-x' : 'resize-y');
      var move = function (e) { onMove(e); };
      var end = function () {
        handle.classList.remove('dragging');
        document.body.classList.remove('is-resizing', 'resize-x', 'resize-y');
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', end);
        handle.removeEventListener('pointercancel', end);
        if (onEnd) onEnd();
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    });
  }

  function init() {
    var sidebarHandle = document.getElementById('sidebarSplitter');
    var editorHandle = document.getElementById('editorSplitter');
    var workspace = document.querySelector('.workspace');
    var main = document.querySelector('.main');
    var editorCard = document.querySelector('.editor-card');
    if (!workspace || !main || !editorCard) return;

    readNumber(KEYS.sidebar).then(function (w) {
      if (w) applySidebar(clamp(w, LIMITS.sidebarMin, LIMITS.sidebarMax));
    });
    readNumber(KEYS.editor).then(function (h) {
      if (h) applyEditor(clamp(h, LIMITS.editorMin, maxEditorHeight()), editorCard);
    });

    function maxEditorHeight() {
      // main 上下 padding 28 + 分隔条 14 + 结果区最小高度
      return Math.max(LIMITS.editorMin, main.clientHeight - 28 - 14 - LIMITS.resultsMin);
    }

    if (sidebarHandle) {
      sidebarHandle.dataset.axis = 'x';
      var sidebarValue = 0;
      drag(sidebarHandle, function (e) {
        var rect = workspace.getBoundingClientRect();
        var cap = Math.min(LIMITS.sidebarMax, rect.width * 0.45);
        sidebarValue = clamp(e.clientX - rect.left, LIMITS.sidebarMin, Math.max(LIMITS.sidebarMin, cap));
        applySidebar(sidebarValue);
      }, function () {
        if (sidebarValue) writeNumber(KEYS.sidebar, sidebarValue);
      });
      sidebarHandle.addEventListener('dblclick', function () {
        applySidebar(DEFAULT_SIDEBAR);
        writeNumber(KEYS.sidebar, DEFAULT_SIDEBAR);
      });
    }

    if (editorHandle) {
      editorHandle.dataset.axis = 'y';
      var editorValue = 0;
      drag(editorHandle, function (e) {
        var rect = editorCard.getBoundingClientRect();
        editorValue = clamp(e.clientY - rect.top, LIMITS.editorMin, maxEditorHeight());
        applyEditor(editorValue, editorCard);
      }, function () {
        if (editorValue) writeNumber(KEYS.editor, editorValue);
      });
      editorHandle.addEventListener('dblclick', function () {
        editorCard.style.flex = '';
        localWrite(KEYS.editor, 0);
        var store = getStore();
        if (store && typeof store.set === 'function') {
          Promise.resolve(store.set(KEYS.editor, 0)).catch(function () {});
        }
      });
    }

    // 窗口尺寸变化后把超出上限的值收回来
    window.addEventListener('resize', function () {
      var card = editorCard.getBoundingClientRect();
      var cap = maxEditorHeight();
      if (card.height > cap + 2) applyEditor(cap, editorCard);
    });
  }

  window.DBLayoutSplit = { init: init };
})();
