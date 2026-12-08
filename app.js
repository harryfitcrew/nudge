/* Nudge phone app. Plain JavaScript, no build step. */
(function () {
  'use strict';

  var C = window.NudgeCore;
  var CFG = window.NUDGE_CONFIG || {};
  var params = new URLSearchParams(location.search);
  var DEMO = !CFG.apiUrl || params.has('demo');
  var P = DEMO ? 'nudge-demo2-' : 'nudge-';
  var esc = C.esc;

  // ------------------------------------------------------------ storage
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } },
    del: function (k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };

  var S = {
    token: store.get(P + 'token', null),
    data: store.get(P + 'data', null),
    tab: 'today', day: null, groupPeriod: 'week', insights: 'me', reportUser: null, reportMonth: null,
    goalsYear: null, goalPick: 0, overlay: null, sync: 'ok', charts: [], pendingCharts: [], celebrated: store.get(P + 'celebrated', {}),
    drafts: {}
  };
  // Things typed on a screen but not saved yet. Kept for this session only (never in long-term storage),
  // so switching to another app and back, or a background refresh, does not wipe them.
  try { S.drafts = JSON.parse(sessionStorage.getItem(P + 'drafts') || '{}') || {}; } catch (e) { S.drafts = {}; }
  function saveDrafts() { try { sessionStorage.setItem(P + 'drafts', JSON.stringify(S.drafts)); } catch (e) { /* ignore */ } }
  function restoreDrafts() {
    Object.keys(S.drafts).forEach(function (id) {
      var el = document.getElementById(id);
      if (el && el.closest('#main') && el.value !== S.drafts[id]) el.value = S.drafts[id];
    });
  }
  var IDX = null;

  // ------------------------------------------------------------ demo back end (runs NudgeCore in the browser)
  function cyrb53(str) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) { try { return crypto.randomUUID(); } catch (e) { /* insecure context */ } }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }
  var Demo = {
    env: null,
    init: function () {
      var saved = store.get(P + 'db', null);
      var db = new C.MemoryDB(saved || undefined);
      var tz = 'Pacific/Auckland';
      var df = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
      var hf = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: 'numeric', hourCycle: 'h23' });
      this.env = {
        db: db, tz: tz, salt: 'demo', hash: cyrb53, uuid: uuid,
        now: function () { return new Date().toISOString(); },
        today: function () { var p = {}; df.formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; }); return p.year + '-' + p.month + '-' + p.day; },
        hour: function () { return +hf.format(new Date()); },
        localDate: function (iso) { var p = {}; df.formatToParts(new Date(iso)).forEach(function (x) { p[x.type] = x.value; }); return p.year + '-' + p.month + '-' + p.day; },
        // A pretend bank, so the bank link can be tried in demo mode.
        http: function (url) { return C.fakeAkahu(url, Demo.env.today()); },
        secrets: {
          get: function (k) { return store.get(P + 'secret-' + k, null); },
          set: function (k, v) { store.set(P + 'secret-' + k, v); },
          del: function (k) { store.del(P + 'secret-' + k); }
        }
      };
      if (!saved) { C.seedDemo(this.env); this.save(); }
    },
    save: function () { store.set(P + 'db', this.env.db.t); },
    call: function (req) {
      var self = this;
      return new Promise(function (resolve, reject) {
        setTimeout(function () {
          try {
            var out = C.handle(self.env, req);
            self.save();
            out.ok = true;
            resolve(JSON.parse(JSON.stringify(out)));
          } catch (e) {
            self.save();
            var err = new Error(e.userMessage || e.message);
            err.code = e.code; err.server = true;
            reject(err);
          }
        }, 120);
      });
    },
    reset: function () {
      [P + 'db', P + 'token', P + 'data', P + 'outbox', P + 'celebrated'].forEach(store.del);
      location.reload();
    }
  };

  // ------------------------------------------------------------ talking to Apps Script
  function api(action, payload) {
    var req = Object.assign({ action: action, token: S.token }, payload || {});
    if (DEMO) {
      return Demo.call(req).catch(function (e) { if (e.code === 'auth') signOutLocal(); throw e; });
    }
    return fetch(CFG.apiUrl, { method: 'POST', body: JSON.stringify(req), redirect: 'follow' })
      .catch(function () {
        var err = new Error('No connection right now'); err.network = true; throw err;
      })
      .then(function (res) {
        return res.json().catch(function () {
          var err = new Error('The server sent back something unexpected. Check the web app URL in config.js.'); err.network = true; throw err;
        });
      })
      .then(function (j) {
        if (!j.ok) {
          var err = new Error(j.error || 'Something went wrong');
          err.code = j.code; err.server = true;
          if (j.code === 'auth') signOutLocal();
          throw err;
        }
        return j;
      });
  }

  // Ticks are saved on the phone first, then sent in the background.
  var Outbox = {
    q: store.get(P + 'outbox', []),
    busy: false,
    save: function () { store.set(P + 'outbox', this.q); },
    push: function (item) {
      this.q = this.q.filter(function (x) { return !(x.habitId === item.habitId && x.date === item.date); });
      this.q.push(item);
      this.save();
      this.flush();
    },
    flush: function () {
      var self = this;
      if (self.busy || !self.q.length || !S.token) { if (!self.q.length) setSync('ok'); return; }
      self.busy = true;
      setSync('saving');
      var item = self.q[0];
      api('saveCheck', item).then(function () {
        self.q.shift(); self.save(); self.busy = false; self.flush();
      }).catch(function (e) {
        self.busy = false;
        if (e.network) { setSync('offline'); setTimeout(function () { self.flush(); }, 15000); return; }
        self.q.shift(); self.save();
        toast(e.message, 'bad');
        self.flush();
        refresh(true);
      });
    }
  };
  window.addEventListener('online', function () { Outbox.flush(); });

  function setSync(s) {
    S.sync = s;
    var el = document.querySelector('.sync');
    if (el) { el.className = 'sync ' + s; el.title = SYNC_TEXT[s]; }
  }
  var SYNC_TEXT = { ok: 'All saved', saving: 'Saving…', offline: 'Offline. Changes will sync when you are back online.' };

  // ------------------------------------------------------------ data helpers
  function D() { return S.data; }
  function today() { return D().today; }
  function me() { return D().me; }
  function idx() { if (!IDX) IDX = C.indexChecks(D().checks); return IDX; }
  function checkFor(hid, date) { return (idx()[hid] || {})[date]; }
  function habitById(id) { return D().habits.filter(function (h) { return h.id === id; })[0]; }
  function goalById(id) { return D().goals.filter(function (g) { return g.id === id; })[0]; }
  function userName(id) { if (id === me().id) return 'You'; var u = D().users.filter(function (x) { return x.id === id; })[0]; return u ? u.name : 'Someone'; }
  function others() { return D().users.filter(function (u) { return u.id !== me().id; }); }
  function isMentor() { return me().role === 'mentor'; }
  function mentees() { return D().users.filter(function (u) { return u.role !== 'mentor'; }); }
  function otherMentees() { return mentees().filter(function (u) { return u.id !== me().id; }); }
  function mentorUser() { return D().users.filter(function (u) { return u.role === 'mentor'; })[0] || null; }
  function encouragementsFor(hid, date) {
    return (D().encouragements || []).filter(function (e) { return e.habitId === hid && e.date === date; });
  }
  function cheerLine(e) {
    return '<span class="cheer">' + esc(e.emoji || '💬') + ' <b>' + esc(userName(e.fromUserId)) + '</b>' + (e.text ? ': ' + esc(e.text) : '') + '</span>';
  }
  function myHabits(all) {
    return D().habits.filter(function (h) { return h.userId === me().id && (all || !h.archived); })
      .sort(function (a, b) { return a.sort - b.sort; });
  }
  function myGoals(year) {
    return D().goals.filter(function (g) { return g.userId === me().id && !g.archived && (!year || g.year === year); });
  }
  function saveData() { store.set(P + 'data', S.data); }
  function setData(d) {
    S.data = d; IDX = null;
    Outbox.q.forEach(applyLocalCheck);
    saveData();
  }
  function applyLocalCheck(item) {
    var id = item.habitId + '|' + item.date, list = D().checks;
    var i = -1;
    for (var k = 0; k < list.length; k++) if (list[k].id === id) { i = k; break; }
    var has = item.status || item.comment || (item.value !== '' && item.value !== null && item.value !== undefined);
    if (has) {
      var c = { id: id, habitId: item.habitId, userId: me().id, date: item.date, status: item.status, value: item.value === '' || item.value === undefined ? null : Number(item.value), comment: item.comment || '' };
      if (i >= 0) list[i] = c; else list.push(c);
    } else if (i >= 0) list.splice(i, 1);
    IDX = null;
  }
  function refresh(silent) {
    return api('bootstrap').then(function (b) {
      setData(b); render();
    }).catch(function (e) {
      if (e.code === 'auth') return;
      if (!silent) toast(e.network ? 'Offline. Showing saved data.' : e.message, 'bad');
    });
  }
  function signOutLocal() {
    S.token = null; S.data = null; IDX = null;
    store.del(P + 'token'); store.del(P + 'data');
    closeSheet(); S.overlay = null;
    renderLogin();
  }

  // ------------------------------------------------------------ formatting
  var DAY3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function dt(d) { return new Date(d + 'T00:00:00Z'); }
  function dayShort(d) { var x = dt(d); return DAY3[x.getUTCDay()] + ' ' + x.getUTCDate() + ' ' + C.MONTHS[x.getUTCMonth()].slice(0, 3); }
  function dayLong(d) { var x = dt(d); return C.DAYS[x.getUTCDay()] + ' ' + x.getUTCDate() + ' ' + C.MONTHS[x.getUTCMonth()]; }
  function hourLabel(h) { if (h === 0) return '12am'; if (h === 12) return '12pm'; return h < 12 ? h + 'am' : (h - 12) + 'pm'; }
  function initials(name) { return esc((name || '?').trim().slice(0, 1).toUpperCase()); }
  function pct(p) { return C.pctText(p); }
  function barHTML(p, extraClass, marker) {
    var w = p === null || p === undefined ? 0 : Math.max(0, Math.min(100, Math.round(p * 100)));
    var m = marker !== undefined && marker !== null ? '<i class="pace" style="left:' + Math.round(Math.min(1, marker) * 100) + '%"></i>' : '';
    return '<div class="bar ' + (extraClass || '') + '"><div class="fill" style="width:' + w + '%"></div>' + m + '</div>';
  }
  var COLOURS = ['#F76707', '#1C7ED6', '#2F9E44', '#AE3EC9', '#0CA678', '#E64980', '#F59F00', '#4263EB', '#868E96', '#C92A2A'];
  function colourFor(userId) {
    var i = D().users.map(function (u) { return u.id; }).indexOf(userId);
    return COLOURS[(i < 0 ? 0 : i) % COLOURS.length];
  }

  // ------------------------------------------------------------ icons
  var IC = {
    done: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    fail: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>',
    skip: '<svg viewBox="0 0 24 24"><path d="M6 7l5 5-5 5M13 7l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    blank: '',
    today: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 12.3l2.7 2.7L16.5 9" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    group: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M16 4.8a3.3 3.3 0 010 6.4M18.5 14.8c1.6.8 2.6 2.4 3 5.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    goals: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/></svg>',
    money: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="13" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3 10h18" stroke="currentColor" stroke-width="2"/><circle cx="16.5" cy="14.5" r="1.5" fill="currentColor"/></svg>',
    insights: '<svg viewBox="0 0 24 24"><path d="M5 20V11M12 20V5M19 20v-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
    back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    logo: '<svg viewBox="0 0 512 512"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff922b"/><stop offset="1" stop-color="#f76707"/></linearGradient></defs><rect width="512" height="512" rx="130" fill="url(#lg)"/><path d="M140 268l78 78 156-176" fill="none" stroke="#fff" stroke-width="58" stroke-linecap="round" stroke-linejoin="round"/><circle cx="392" cy="128" r="34" fill="#fff" opacity=".9"/></svg>'
  };
  var STATUS_LABEL = { done: 'Done', fail: 'Fail', skip: 'Skip', '': 'Blank' };

  // ------------------------------------------------------------ shell
  var TABS = [['today', 'Today'], ['group', 'Group'], ['goals', 'Goals'], ['money', 'Money'], ['insights', 'Insights']];
  var MENTOR_TABS = [['checkins', 'Check-ins'], ['group', 'Group'], ['insights', 'Insights']];
  function tabList() { return isMentor() ? MENTOR_TABS : TABS; }

  function render() {
    if (!S.token || !S.data) return renderLogin();
    destroyCharts();
    var app = document.getElementById('app');
    var body;
    if (S.overlay) body = renderOverlay();
    else {
      if (!tabList().some(function (t) { return t[0] === S.tab; })) S.tab = tabList()[0][0];
      body = ({ today: viewToday, checkins: viewCheckins, group: viewGroup, goals: viewGoals, money: viewMoney, insights: viewInsights })[S.tab]();
    }
    app.className = S.overlay ? 'has-overlay' : '';
    app.innerHTML =
      '<header class="top">' +
      (S.overlay ? '<button class="icon-btn" data-act="closeOverlay" aria-label="Back">' + IC.back + '</button><h1 class="top-title">' + esc(overlayTitle()) + '</h1>' :
        '<div class="brand">' + IC.logo + '<span>Nudge</span></div>') +
      '<div class="top-right"><button class="sync ' + S.sync + '" data-act="refresh" title="' + SYNC_TEXT[S.sync] + '" aria-label="Refresh"></button>' +
      (S.overlay ? '' : '<button class="avatar" data-act="openSettings" aria-label="Settings" style="background:' + colourFor(me().id) + '">' + initials(me().name) + '</button>') + '</div></header>' +
      (DEMO ? '<div class="demo-bar">Demo mode: sample data, saved only on this device</div>' : '') +
      '<main id="main">' + body + '</main>' +
      (S.overlay ? '' : '<nav class="tabs">' + tabList().map(function (t) {
        return '<button class="' + (S.tab === t[0] ? 'on' : '') + '" data-act="tab" data-tab="' + t[0] + '">' + IC[t[0] === 'checkins' ? 'today' : t[0]] + '<span>' + t[1] + '</span></button>';
      }).join('') + '</nav>');
    restoreDrafts();
    mountCharts();
  }

  function renderLoading() {
    document.getElementById('app').innerHTML = '<div class="login"><div class="login-logo">' + IC.logo + '</div><p class="muted">Loading…</p></div>';
  }

  // ------------------------------------------------------------ login
  var Login = { users: null, pick: null, pin: '', busy: false, error: '' };
  function renderLogin() {
    destroyCharts();
    var app = document.getElementById('app');
    app.className = '';
    if (!Login.users) {
      app.innerHTML = '<div class="login"><div class="login-logo">' + IC.logo + '</div><h1>Nudge</h1><p class="muted">Loading the crew…</p></div>';
      api('users').then(function (r) { Login.users = r.users; Login.groups = r.groups || []; renderLogin(); })
        .catch(function (e) {
          app.innerHTML = '<div class="login"><div class="login-logo">' + IC.logo + '</div><h1>Nudge</h1><p class="error">' + esc(e.message) + '</p><button class="btn primary" data-act="retryLogin">Try again</button></div>';
        });
      return;
    }
    var html = '<div class="login"><div class="login-logo">' + IC.logo + '</div><h1>Nudge</h1>';
    if (!Login.pick) {
      html += '<h2>Who is checking in?</h2>';
      var n = 0;
      (Login.groups.length ? Login.groups : [{ id: '', name: '' }]).forEach(function (g) {
        var ppl = Login.users.filter(function (u) { return !Login.groups.length || u.groupId === g.id; })
          .sort(function (a, b) { return (a.role === 'mentor' ? 0 : 1) - (b.role === 'mentor' ? 0 : 1); });
        if (!ppl.length) return;
        if (Login.groups.length > 1) html += '<h3 class="who-group">' + esc(g.name) + '</h3>';
        html += '<div class="who">' + ppl.map(function (u) {
          return '<button class="who-btn" data-act="pickUser" data-id="' + esc(u.id) + '"><span class="avatar big" style="background:' + COLOURS[(n++) % COLOURS.length] + '">' + initials(u.name) + '</span><span>' + esc(u.name) + '</span>' +
            (u.role === 'mentor' ? '<small class="role-tag">Mentor</small>' : '') + '</button>';
        }).join('') + '</div>';
      });
      if (!Login.users.length) html += '<p class="muted">Nobody has been added yet. Run Nudge > Set up Nudge in the Google Sheet.</p>';
      if (DEMO) html += '<p class="muted small demo-hint">Demo: try Sam (a mentee and the admin) or Mia (the mentor). Every PIN is 1234.</p>';
    } else {
      var u = Login.users.filter(function (x) { return x.id === Login.pick; })[0];
      html += '<h2>Hi ' + esc(u ? u.name : '') + ', enter your PIN</h2>' +
        '<div class="pin-dots ' + (Login.error ? 'shake' : '') + '">' + [0, 1, 2, 3].map(function (i) { return '<i class="' + (i < Login.pin.length ? 'on' : '') + '"></i>'; }).join('') + '</div>' +
        '<p class="error">' + esc(Login.error) + '</p>' +
        '<div class="keypad">' + ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'back', '0', 'del'].map(function (k) {
          if (k === 'back') return '<button class="key ghost" data-act="pinBack">Back</button>';
          if (k === 'del') return '<button class="key ghost" data-act="pinDel" aria-label="Delete">⌫</button>';
          return '<button class="key" data-act="pinKey" data-k="' + k + '">' + k + '</button>';
        }).join('') + '</div>' + (DEMO ? '<p class="muted small">Demo PIN: 1234</p>' : '');
    }
    html += '</div>';
    app.innerHTML = html;
  }
  function pinKey(k) {
    if (Login.busy || Login.pin.length >= 4) return;
    Login.pin += k; Login.error = '';
    renderLogin();
    if (Login.pin.length === 4) {
      Login.busy = true;
      api('login', { userId: Login.pick, pin: Login.pin }).then(function (r) {
        S.token = r.token; store.set(P + 'token', r.token);
        Login.busy = false; Login.pin = ''; Login.pick = null;
        renderLoading();
        return refresh();
      }).catch(function (e) {
        Login.busy = false; Login.pin = ''; Login.error = e.message;
        renderLogin();
      });
    }
  }

  // ------------------------------------------------------------ TODAY
  function viewToday() {
    var t = today(), day = S.day && S.day >= C.addDays(t, -2) && S.day <= t ? S.day : t;
    S.day = day;
    var days = [t, C.addDays(t, -1), C.addDays(t, -2)];
    var hs = myHabits().filter(function (h) { return h.createdAt <= day; });
    var due = hs.filter(function (h) { return !C.isFlexible(h) && C.isDue(h, day); });
    var flex = hs.filter(function (h) { return C.isFlexible(h); });
    var off = hs.filter(function (h) { return !C.isFlexible(h) && !C.isDue(h, day); });
    var doneN = due.filter(function (h) { return (checkFor(h.id, day) || {}).status === 'done'; }).length;
    var handled = due.filter(function (h) { var s = (checkFor(h.id, day) || {}).status; return s === 'done' || s === 'skip'; }).length;
    var best = 0;
    myHabits().forEach(function (h) { var s = C.currentStreak(h, idx()[h.id], t); if (!C.isFlexible(h) && s.n > best) best = s.n; });

    var html = '<div class="chips">' + days.map(function (d, i) {
      return '<button class="chip ' + (d === day ? 'on' : '') + '" data-act="day" data-d="' + d + '">' + (i === 0 ? 'Today' : i === 1 ? 'Yesterday' : dayShort(d)) + '</button>';
    }).join('') + '</div>';

    html += goalReminder();

    var p = due.length ? doneN / due.length : null;
    var allDone = due.length && handled === due.length;
    html += '<section class="card summary"><div class="ring" style="--p:' + Math.round((p || 0) * 100) + '"><span>' + (due.length ? doneN + '/' + due.length : '–') + '</span></div><div>' +
      '<h2>' + (allDone ? 'All done. Legend! 🎉' : due.length ? (day === t ? 'Today' : dayLong(day)) : 'Nothing due') + '</h2>' +
      '<p class="muted">' + (due.length ? (allDone ? 'Every habit due ' + (day === t ? 'today' : 'that day') + ' is ticked off' : plural(due.length - handled, 'habit', 'habits') + ' still to go') : 'Add a habit to get started') + '</p>' +
      (best >= 2 ? '<p class="streak-line">🔥 Best current streak: ' + best + ' days</p>' : '') + '</div></section>';

    if (!hs.length) {
      html += '<section class="empty"><div class="empty-emoji">🌱</div><h2>Start with one small habit</h2><p class="muted">Pick something you can do even on a bad day. You can always add more.</p><button class="btn primary" data-act="newHabit">' + IC.plus + ' Add your first habit</button></section>';
      return html;
    }
    if (due.length) html += '<h3 class="section-title">Due ' + (day === t ? 'today' : 'on ' + dayShort(day)) + '</h3><div class="list">' + due.map(function (h) { return habitRow(h, day); }).join('') + '</div>';
    if (flex.length) html += '<h3 class="section-title">Flexible</h3><div class="list">' + flex.map(function (h) { return habitRow(h, day); }).join('') + '</div>';
    if (off.length) html += '<p class="muted small not-due">Not due ' + (day === t ? 'today' : 'that day') + ': ' + off.map(function (h) { return esc(h.emoji + ' ' + h.name); }).join(', ') + '</p>';
    html += '<button class="btn add" data-act="newHabit">' + IC.plus + ' New habit</button>';
    return html;
  }
  function plural(n, a, b) { return C.plural(n, a, b); }

  function goalReminder() {
    var y = +today().slice(0, 4);
    var goals = myGoals(y);
    var rocks = D().rocks.filter(function (r) { return r.userId === me().id && r.month === C.monthOf(today()); });
    var html = '';
    if (goals.length) {
      var g = goals[(S.goalPick + C.daysBetween(y + '-01-01', today())) % goals.length];
      var gp = g.target ? Math.min(1, g.progress / g.target) : null;
      var cat = C.categoryOf(g.category);
      html += '<section class="card goal-reminder" data-act="nextGoal"><div class="eyebrow">' + cat.emoji + ' ' + esc(cat.name) + ' goal, ' + y + (goals.length > 1 ? ' <span class="muted">(tap for next)</span>' : '') + '</div>' +
        '<div class="goal-title">' + esc(g.title) + '</div>' + (g.why ? '<div class="muted small">' + esc(g.why) + '</div>' : '') +
        (g.target ? barHTML(gp, 'thin', g.pace) + '<div class="small muted">' + C.thousands(g.progress) + ' of ' + C.thousands(g.target) + ' ' + esc(g.unit) + ', ' + paceText(g) + '</div>' : '') + '</section>';
    }
    html += missingGoalsCard();
    if (rocks.length) {
      html += '<button class="rock-strip" data-act="tab" data-tab="goals"><span>🪨 ' + esc(C.monthName(C.monthOf(today()))) + ' rocks</span>' + rocks.map(function (r) {
        return '<span class="rock-chip r-' + (r.result || 'open') + '">' + esc(r.title) + '</span>';
      }).join('') + '</button>';
    }
    return html;
  }
  function missingCats(year) {
    var goals = myGoals(year);
    return C.CATEGORIES.filter(function (c) { return !goals.some(function (g) { return g.category === c.id; }); });
  }
  function missingGoalsCard() {
    var y = +today().slice(0, 4), m = +today().slice(5, 7);
    var miss = missingCats(y), html = '';
    if (miss.length) {
      html += '<button class="card nudge-card" data-act="tab" data-tab="goals"><span class="nudge-emoji">🎯</span><span><b>' + (miss.length === 5 ? 'Set your ' + y + ' goals' : 'Missing ' + y + ' goal' + (miss.length > 1 ? 's' : '')) + '</b>' +
        '<small>' + (miss.length === 5 ? 'One for each area: Health, Moral, Family, Financial, Care & Giving' : miss.map(function (c) { return c.emoji + ' ' + esc(c.name); }).join(', ')) + '</small></span><span class="chev">›</span></button>';
    }
    if (m === 12) {
      var next = missingCats(y + 1);
      if (next.length) html += '<button class="card nudge-card soft" data-act="goalsNext"><span class="nudge-emoji">🗓️</span><span><b>Plan your ' + (y + 1) + ' goals</b><small>' + (5 - next.length) + ' of 5 areas done</small></span><span class="chev">›</span></button>';
    }
    return html;
  }
  function paceText(g) {
    if (!g.target) return '';
    var p = g.progress / g.target;
    if (g.year > +today().slice(0, 4)) return 'starts in January';
    if (p >= g.pace) return '<span class="good">ahead of pace</span>';
    var gap = Math.round((g.pace - p) * g.target);
    return '<span class="warn">' + C.thousands(gap) + ' behind pace</span>';
  }

  function habitRow(h, day) {
    var c = checkFor(h.id, day), st = c ? c.status : '';
    var by = idx()[h.id];
    var streak = C.currentStreak(h, by, today());
    var sub;
    if (C.isFlexible(h)) {
      var bp = C.bucketProgress(h, by, day);
      sub = bp.done + ' of ' + bp.target + ' ' + bp.label + (bp.done >= bp.target && bp.target ? ' ✓' : '');
    } else sub = C.scheduleText(h);
    if (h.target && c && c.value !== null && c.value !== undefined) sub += ', logged ' + C.thousands(c.value) + (h.unit ? ' ' + h.unit : '');
    var flame = streak.n >= 2 ? '<span class="streak" title="Current streak">🔥' + streak.n + '</span>' : '';
    return '<div class="habit st-' + (st || 'none') + '">' +
      '<button class="tick" data-act="quick" data-h="' + h.id + '" aria-label="Mark ' + esc(h.name) + ' done">' + IC[st || 'blank'] + '</button>' +
      '<button class="habit-main" data-act="openCheck" data-h="' + h.id + '"><span class="emoji">' + esc(h.emoji) + '</span><span class="habit-text"><span class="habit-name">' + esc(h.name) + '</span>' +
      '<span class="habit-sub">' + esc(sub) + shareBadge(h.shareWith) + '</span>' + (c && c.comment ? '<span class="habit-comment">💬 ' + esc(c.comment) + '</span>' : '') +
      encouragementsFor(h.id, day).map(cheerLine).join('') + '</span>' + flame + '</button></div>';
  }
  function shareBadge(s) {
    if (s === 'all') return '';
    return s ? ' · 👥 ' + s.split(',').length : ' · 🔒';
  }

  function quickTick(hid) {
    var h = habitById(hid), day = S.day || today();
    if (h.target) return openCheck(hid);
    var c = checkFor(hid, day) || {};
    var next = c.status === 'done' ? '' : 'done';
    saveCheck(h, day, next, c.value === null || c.value === undefined ? '' : c.value, c.comment || '');
  }
  function saveCheck(h, day, status, value, comment) {
    var before = C.currentStreak(h, idx()[h.id], today()).n;
    var item = { habitId: h.id, date: day, status: status, value: value, comment: comment };
    applyLocalCheck(item);
    saveData();
    Outbox.push(item);
    if (navigator.vibrate && status === 'done') { try { navigator.vibrate(12); } catch (e) { /* ignore */ } }
    render();
    if (status === 'done') celebrate(h, day, before);
  }
  var MILESTONES = [3, 7, 14, 21, 30, 50, 75, 100, 150, 200, 365];
  function celebrate(h, day, before) {
    var t = today();
    var after = C.currentStreak(h, idx()[h.id], t);
    if (after.n > before && MILESTONES.indexOf(after.n) >= 0) {
      var key = h.id + ':' + after.n + ':' + t;
      if (!S.celebrated[key]) {
        S.celebrated[key] = 1; store.set(P + 'celebrated', S.celebrated);
        confetti(); toast('🔥 ' + after.n + ' ' + after.unit + ' in a row on ' + h.name + '!', 'good');
        return;
      }
    }
    if (day !== t) return;
    var due = myHabits().filter(function (x) { return !C.isFlexible(x) && C.isDue(x, t) && x.createdAt <= t; });
    var finished = due.length && due.every(function (x) { var s = (checkFor(x.id, t) || {}).status; return s === 'done' || s === 'skip'; });
    if (finished && !S.celebrated['all:' + t]) {
      S.celebrated['all:' + t] = 1; store.set(P + 'celebrated', S.celebrated);
      confetti(); toast('All done for today. Nice work! 🎉', 'good');
    }
  }

  function openCheck(hid) {
    var h = habitById(hid), day = S.day || today();
    var c = checkFor(hid, day) || {};
    S.check = { hid: hid, day: day, status: c.status || '', manual: !!c.status };
    var statuses = ['done', 'fail', 'skip', ''];
    showSheet('<div class="sheet-head"><span class="emoji big">' + esc(h.emoji) + '</span><div><h2>' + esc(h.name) + '</h2><p class="muted">' + dayLong(day) + '</p></div></div>' +
      '<div class="status-grid">' + statuses.map(function (s) {
        return '<button type="button" class="status-btn s-' + (s || 'blank') + (S.check.status === s ? ' on' : '') + '" data-act="pickStatus" data-s="' + s + '"><span class="status-ic">' + (IC[s || 'blank'] || '') + '</span>' + STATUS_LABEL[s] + '</button>';
      }).join('') + '</div>' +
      (h.target ? '<label class="field"><span>How many' + (h.unit ? ' ' + esc(h.unit) : '') + '? Target is ' + C.thousands(h.target) + '</span><input id="ck-value" type="number" inputmode="decimal" min="0" step="any" value="' + (c.value === null || c.value === undefined ? '' : c.value) + '" data-input="ckValue"></label>' : '') +
      '<label class="field"><span>Comment (optional)</span><textarea id="ck-comment" rows="2" maxlength="500" placeholder="How did it go?">' + esc(c.comment || '') + '</textarea></label>' +
      '<div class="sheet-actions"><button class="btn ghost" data-act="editHabit" data-h="' + hid + '">' + IC.edit + ' Edit habit</button><button class="btn primary" data-act="saveCheckSheet">Save</button></div>');
  }
  function pickStatus(s) {
    S.check.status = s; S.check.manual = true;
    document.querySelectorAll('.status-btn').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-s') === s); });
  }
  function onValueInput() {
    var h = habitById(S.check.hid), v = document.getElementById('ck-value').value;
    if (S.check.manual && S.check.status === 'skip') return;
    var n = Number(v);
    var s = v === '' ? S.check.status : n >= h.target ? 'done' : 'fail';
    S.check.status = s;
    document.querySelectorAll('.status-btn').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-s') === s); });
  }
  function saveCheckSheet() {
    var h = habitById(S.check.hid);
    var v = h.target ? document.getElementById('ck-value').value : '';
    if (v !== '' && (isNaN(Number(v)) || Number(v) < 0)) return toast('Enter a valid number', 'bad');
    var comment = document.getElementById('ck-comment').value.trim();
    closeSheet();
    saveCheck(h, S.check.day, S.check.status, v === '' ? '' : Number(v), comment);
  }

  // ------------------------------------------------------------ habit editor
  var EMOJIS = ['💧', '🏋️', '🏃', '📖', '🧘', '🥗', '😴', '📵', '✍️', '🚶', '💰', '🦷', '🧹', '🎸', '🙏', '☀️'];
  function openHabitEditor(hid) {
    var h = hid ? habitById(hid) : null;
    var sched = h ? h.schedule : 'daily';
    var goals = myGoals(+today().slice(0, 4)).concat(myGoals(+today().slice(0, 4) + 1));
    var days = h && h.days.length ? h.days : [1, 2, 3, 4, 5];
    showSheet('<h2>' + (h ? 'Edit habit' : 'New habit') + '</h2>' +
      '<div class="emoji-row"><input id="hb-emoji" class="emoji-input" maxlength="8" value="' + esc(h ? h.emoji : '✅') + '" aria-label="Emoji">' +
      '<div class="emoji-picks">' + EMOJIS.map(function (e) { return '<button type="button" data-act="pickEmoji" data-e="' + e + '">' + e + '</button>'; }).join('') + '</div></div>' +
      '<label class="field"><span>Habit</span><input id="hb-name" maxlength="60" placeholder="e.g. Drink 2L of water" value="' + esc(h ? h.name : '') + '"></label>' +
      '<div class="field"><span>How often?</span><div class="seg wrap" id="hb-sched">' +
      [['daily', 'Every day'], ['weekdays', 'Set days'], ['perWeek', 'X a week'], ['perMonth', 'X a month']].map(function (o) {
        return '<button type="button" class="' + (sched === o[0] ? 'on' : '') + '" data-act="schedMode" data-v="' + o[0] + '">' + o[1] + '</button>';
      }).join('') + '</div></div>' +
      '<div class="field sched-days ' + (sched === 'weekdays' ? '' : 'hidden') + '"><span>Which days?</span><div class="days">' +
      [1, 2, 3, 4, 5, 6, 0].map(function (d) { return '<button type="button" class="' + (days.indexOf(d) >= 0 ? 'on' : '') + '" data-act="toggleDay" data-d="' + d + '">' + DAY3[d].slice(0, 2) + '</button>'; }).join('') + '</div></div>' +
      '<label class="field sched-times ' + (sched === 'perWeek' || sched === 'perMonth' ? '' : 'hidden') + '"><span>How many times?</span><input id="hb-times" type="number" inputmode="numeric" min="1" max="31" value="' + (h && C.isFlexible(h) ? h.timesPer : 3) + '"></label>' +
      '<label class="toggle"><input type="checkbox" id="hb-num" data-act="numToggle" ' + (h && h.target ? 'checked' : '') + '><span>Track a number (e.g. pages, km, steps)</span></label>' +
      '<div class="row2 num-fields ' + (h && h.target ? '' : 'hidden') + '"><label class="field"><span>Target each time</span><input id="hb-target" type="number" inputmode="decimal" min="0" step="any" value="' + (h && h.target ? h.target : '') + '"></label>' +
      '<label class="field"><span>Unit</span><input id="hb-unit" maxlength="20" placeholder="pages" value="' + esc(h ? h.unit : '') + '"></label></div>' +
      (goals.length ? '<label class="field"><span>Counts towards a yearly goal?</span><select id="hb-goal"><option value="">No goal</option>' + goals.map(function (g) {
        return '<option value="' + g.id + '" ' + (h && h.goalId === g.id ? 'selected' : '') + '>' + esc(g.title) + ' (' + g.year + ')</option>';
      }).join('') + '</select><small class="hint">Each tick adds 1 to the goal, or the number you log if this habit tracks a number.</small></label>' : '') +
      '<div class="field"><span>Who can see this habit?</span>' + sharePicker(h ? h.shareWith : undefined, true) + '</div>' +
      '<div class="sheet-actions">' + (h ? '<button class="btn ghost danger" data-act="archiveHabit" data-h="' + h.id + '">Archive</button>' : '') +
      '<button class="btn primary" data-act="saveHabit" data-h="' + (h ? h.id : '') + '">' + (h ? 'Save' : 'Add habit') + '</button></div>');
  }
  function sharePicker(current, isHabit) {
    var mode = current === undefined ? '' : current === 'all' ? 'all' : current === '' ? 'me' : 'some';
    var ids = mode === 'some' ? current.split(',') : [];
    var ppl = otherMentees();
    var mentor = mentorUser();
    return '<div class="share" data-mode="' + mode + '"><div class="seg">' +
      [['all', 'Everyone'], ['some', 'Choose people'], ['me', 'Only me']].map(function (o) {
        if (o[0] === 'some' && !ppl.length) return '';
        return '<button type="button" class="' + (mode === o[0] ? 'on' : '') + '" data-act="shareMode" data-v="' + o[0] + '">' + o[1] + '</button>';
      }).join('') + '</div>' +
      '<div class="share-people ' + (mode === 'some' ? '' : 'hidden') + '">' + ppl.map(function (u) {
        return '<label class="pill"><input type="checkbox" value="' + esc(u.id) + '" ' + (ids.indexOf(u.id) >= 0 ? 'checked' : '') + '><span>' + esc(u.name) + '</span></label>';
      }).join('') + '</div>' + (isHabit ? '<small class="hint">Only habits shared with everyone count on the group leaderboard.</small>' : '') +
      (mentor ? '<small class="hint">👀 Your mentor, ' + esc(mentor.name) + ', can always see everything.</small>' : '') + '</div>';
  }
  function readShare(root) {
    var box = root.querySelector('.share'), m = box.getAttribute('data-mode');
    if (!m) { toast('Choose who can see this', 'bad'); return undefined; }
    if (m === 'all') return 'all';
    if (m === 'me') return '';
    var ids = Array.prototype.map.call(box.querySelectorAll('input:checked'), function (i) { return i.value; });
    if (!ids.length) { toast('Tick at least one person, or choose Only me', 'bad'); return undefined; }
    return ids;
  }
  function saveHabit(btn) {
    var root = document.getElementById('sheet');
    var sched = root.querySelector('#hb-sched .on').getAttribute('data-v');
    var share = readShare(root);
    if (share === undefined) return;
    var num = root.querySelector('#hb-num').checked;
    var habit = {
      id: btn.getAttribute('data-h') || undefined,
      emoji: root.querySelector('#hb-emoji').value.trim(),
      name: root.querySelector('#hb-name').value.trim(),
      schedule: sched,
      days: Array.prototype.map.call(root.querySelectorAll('.days .on'), function (b) { return +b.getAttribute('data-d'); }),
      timesPer: +root.querySelector('#hb-times').value,
      target: num ? root.querySelector('#hb-target').value : '',
      unit: num ? root.querySelector('#hb-unit').value.trim() : '',
      goalId: root.querySelector('#hb-goal') ? root.querySelector('#hb-goal').value : '',
      shareWith: share
    };
    if (num && !(Number(habit.target) > 0)) return toast('Enter a target number', 'bad');
    busy(btn, true);
    api('saveHabit', { habit: habit }).then(function (r) {
      var list = D().habits, i = list.map(function (x) { return x.id; }).indexOf(r.habit.id);
      if (i >= 0) list[i] = r.habit; else list.push(r.habit);
      saveData(); closeSheet(); render();
      toast(habit.id ? 'Habit saved' : 'Habit added. You have got this!', 'good');
      refresh(true);
    }).catch(function (e) { busy(btn, false); toast(e.message, 'bad'); });
  }
  function archiveHabit(hid, archived) {
    var h = habitById(hid);
    var go = archived === false ? Promise.resolve(true) : ask('Archive ' + h.name + '?', { detail: 'Its history is kept and you can restore it from Settings.', ok: 'Archive', danger: true });
    go.then(function (yes) { if (yes) doArchiveHabit(hid, archived); });
  }
  function doArchiveHabit(hid, archived) {
    api('archiveHabit', { id: hid, archived: archived !== false }).then(function (r) {
      var list = D().habits, i = list.map(function (x) { return x.id; }).indexOf(hid);
      if (i >= 0) list[i] = r.habit;
      saveData(); closeSheet(); render(); toast(archived === false ? 'Habit restored' : 'Habit archived');
    }).catch(function (e) { toast(e.message, 'bad'); });
  }

  // ------------------------------------------------------------ GROUP
  function periodRange(p) {
    var t = today();
    if (p === 'week') return [C.mondayOf(t), C.addDays(C.mondayOf(t), 6), 'this week'];
    if (p === 'month') return [C.monthStart(C.monthOf(t)), C.monthEnd(C.monthOf(t)), 'in ' + C.monthName(C.monthOf(t))];
    var lm = C.addMonths(C.monthOf(t), -1);
    return [C.monthStart(lm), C.monthEnd(lm), 'in ' + C.monthName(lm)];
  }
  function viewGroup() {
    var t = today(), r = periodRange(S.groupPeriod);
    var lb = C.leaderboard(D(), r[0], r[1], t);
    var medals = ['🥇', '🥈', '🥉'];
    var rank = 0, lastPct = null, shown = 0;
    var mentor = mentorUser();
    var html = '<h2 class="page-title">' + esc(D().groupName || 'The group') + '</h2>' +
      (mentor ? '<p class="muted small group-mentor">Mentor: <b>' + esc(mentor.id === me().id ? 'You' : mentor.name) + '</b></p>' : '') +
      '<div class="seg full">' + [['week', 'This week'], ['month', 'This month'], ['last', 'Last month']].map(function (o) {
        return '<button class="' + (S.groupPeriod === o[0] ? 'on' : '') + '" data-act="groupPeriod" data-v="' + o[0] + '">' + o[1] + '</button>';
      }).join('') + '</div>';
    html += '<section class="card"><h3>Leaderboard</h3><div class="leader">' + lb.map(function (x) {
      if (x.pct !== null) { shown++; if (x.pct !== lastPct) rank = shown; lastPct = x.pct; }
      var isMe = x.userId === me().id;
      return '<button class="lb-row ' + (isMe ? 'me' : '') + '" data-act="openPerson" data-id="' + esc(x.userId) + '"><span class="lb-rank">' + (x.pct === null ? '' : rank <= 3 ? medals[rank - 1] : rank) + '</span>' +
        '<span class="avatar sm" style="background:' + colourFor(x.userId) + '">' + initials(x.name) + '</span><span class="lb-name">' + esc(isMe ? 'You' : x.name) +
        '<small>' + (x.habits ? plural(x.habits, 'shared habit', 'shared habits') : 'No habits shared with everyone') + '</small></span>' +
        '<span class="lb-bar">' + barHTML(x.pct) + '</span><span class="lb-pct">' + pct(x.pct) + '</span></button>';
    }).join('') + '</div><p class="muted small">Completion ' + r[2] + ', counting only habits shared with everyone. Skips are left out.</p></section>';

    var lm = C.addMonths(C.monthOf(t), -1);
    var aw = C.awards(D(), lm, t);
    var cards = [['🏆', 'MVP', aw.mvp], ['📈', 'Most Improved', aw.mostImproved], ['🪨', 'Rock Star', aw.rockStar], ['🥄', 'Wooden Spoon', aw.woodenSpoon]];
    html += '<section class="card"><h3>' + esc(C.monthName(lm)) + ' awards</h3><div class="awards">' + cards.map(function (c) {
      return '<div class="award ' + (c[2] ? '' : 'empty') + '"><div class="award-emoji">' + c[0] + '</div><div class="award-name">' + c[1] + '</div>' +
        (c[2] ? '<div class="award-who">' + esc(c[2].names.join(' & ')) + '</div><div class="muted small">' + esc(c[2].detail) + '</div>' : '<div class="muted small">Not awarded</div>') + '</div>';
    }).join('') + '</div></section>';

    html += '<h3 class="section-title">Today in the group</h3>';
    var feed = otherMentees().map(function (u) {
      var hs = D().habits.filter(function (h) { return h.userId === u.id && !h.archived && h.createdAt <= t && (C.isFlexible(h) || C.isDue(h, t)); });
      if (!hs.length) return '';
      var items = hs.map(function (h) {
        var c = checkFor(h.id, t), st = c ? c.status : '';
        var extra = C.isFlexible(h) ? (function () { var b = C.bucketProgress(h, idx()[h.id], t); return ' <small class="muted">' + b.done + '/' + b.target + '</small>'; })() : '';
        return '<div class="feed-item"><span class="dot st-' + (st || 'none') + '">' + (IC[st || 'blank'] || '') + '</span><span>' + esc(h.emoji + ' ' + h.name) + extra + (c && c.comment ? '<span class="feed-comment">“' + esc(c.comment) + '”</span>' : '') + '</span></div>';
      }).join('');
      return '<section class="card person-card"><button class="person-head" data-act="openPerson" data-id="' + esc(u.id) + '"><span class="avatar sm" style="background:' + colourFor(u.id) + '">' + initials(u.name) + '</span><b>' + esc(u.name) + '</b><span class="muted small">See more ›</span></button>' + items + '</section>';
    }).join('');
    html += feed || '<p class="muted">Nobody else has shared habits with you yet.</p>';
    return html;
  }

  // ------------------------------------------------------------ MENTOR: check-ins
  var CHEERS = ['👏', '🔥', '💪', '❤️', '🙌', '🎉'];
  function viewCheckins() {
    var t = today(), day = S.day && S.day >= C.addDays(t, -2) && S.day <= t ? S.day : t;
    S.day = day;
    var days = [t, C.addDays(t, -1), C.addDays(t, -2)];
    var ws = C.mondayOf(t), we = C.addDays(ws, 6);
    var html = '<h2 class="page-title">Check-ins</h2><p class="muted small">' + esc(D().groupName || '') + '. Tap 👏 to cheer someone on.</p>' +
      '<div class="chips">' + days.map(function (d, i) {
        return '<button class="chip ' + (d === day ? 'on' : '') + '" data-act="day" data-d="' + d + '">' + (i === 0 ? 'Today' : i === 1 ? 'Yesterday' : dayShort(d)) + '</button>';
      }).join('') + '</div>';
    var ppl = mentees();
    if (!ppl.length) return html + '<section class="empty"><div class="empty-emoji">👋</div><h2>No mentees yet</h2><p class="muted">Add people to your group in Settings.</p><button class="btn primary" data-act="openSettings">Open Settings</button></section>';
    html += ppl.map(function (u) {
      var hs = D().habits.filter(function (h) { return h.userId === u.id && !h.archived && h.createdAt <= day && (C.isFlexible(h) || C.isDue(h, day)); });
      var all = D().habits.filter(function (h) { return h.userId === u.id && !h.archived; });
      var week = C.ratio(C.combine(all.map(function (h) { return C.habitStats(h, idx()[h.id], ws, we, t); })));
      var filled = hs.filter(function (h) { return checkFor(h.id, day); }).length;
      var items = hs.map(function (h) {
        var c = checkFor(h.id, day), st = c ? c.status : '';
        var cheers = encouragementsFor(h.id, day);
        var mine = cheers.filter(function (e) { return e.fromUserId === me().id; })[0];
        var extra = C.isFlexible(h) ? (function () { var b = C.bucketProgress(h, idx()[h.id], day); return ' <small class="muted">' + b.done + '/' + b.target + '</small>'; })() : '';
        return '<div class="feed-item"><span class="dot st-' + (st || 'none') + '">' + (IC[st || 'blank'] || '') + '</span><span class="feed-main">' + esc(h.emoji + ' ' + h.name) + extra +
          (h.shareWith === 'all' ? '' : ' <small class="muted">🔒</small>') +
          (c && c.comment ? '<span class="feed-comment">“' + esc(c.comment) + '”</span>' : '') + cheers.map(cheerLine).join('') + '</span>' +
          (c ? '<button class="cheer-btn ' + (mine ? 'on' : '') + '" data-act="openCheer" data-h="' + h.id + '" data-d="' + day + '" aria-label="Cheer">' + (mine ? esc(mine.emoji || '💬') : '👏') + '</button>' : '') + '</div>';
      }).join('');
      return '<section class="card person-card"><button class="person-head" data-act="openPerson" data-id="' + esc(u.id) + '"><span class="avatar sm" style="background:' + colourFor(u.id) + '">' + initials(u.name) + '</span>' +
        '<b>' + esc(u.name) + '</b><span class="muted small">' + pct(week) + ' this week ›</span></button>' +
        (hs.length ? (filled ? '' : '<p class="muted small">Nothing filled in ' + (day === t ? 'yet today' : 'for this day') + '.</p>') + items : '<p class="muted small">Nothing due.</p>') + '</section>';
    }).join('');
    return html;
  }
  function openCheer(hid, day) {
    var h = habitById(hid), c = checkFor(hid, day) || {};
    var mine = encouragementsFor(hid, day).filter(function (e) { return e.fromUserId === me().id; })[0] || {};
    S.cheer = { hid: hid, day: day, emoji: mine.emoji || '👏' };
    showSheet('<h2>Cheer on ' + esc(userName(h.userId)) + '</h2><p class="muted">' + esc(h.emoji + ' ' + h.name) + ', ' + dayLong(day) + ': <b>' + (STATUS_LABEL[c.status] || '') + '</b>' + (c.comment ? '<br>“' + esc(c.comment) + '”' : '') + '</p>' +
      '<div class="cheer-picks">' + CHEERS.map(function (e) { return '<button type="button" class="' + (S.cheer.emoji === e ? 'on' : '') + '" data-act="pickCheer" data-e="' + e + '">' + e + '</button>'; }).join('') + '</div>' +
      '<label class="field"><span>Message (optional)</span><input id="cheer-text" maxlength="200" placeholder="e.g. Proud of you!" value="' + esc(mine.text || '') + '"></label>' +
      '<div class="sheet-actions">' + (mine.id ? '<button class="btn ghost danger" data-act="removeCheer">Remove</button>' : '') + '<button class="btn primary" data-act="saveCheer">Send</button></div>');
  }
  function saveCheer(remove) {
    var c = S.cheer, text = remove ? '' : document.getElementById('cheer-text').value.trim(), emoji = remove ? '' : c.emoji;
    var list = D().encouragements = D().encouragements || [];
    var id = c.hid + '|' + c.day + '|' + me().id;
    for (var i = list.length - 1; i >= 0; i--) if (list[i].id === id) list.splice(i, 1);
    if (!remove) list.push({ id: id, habitId: c.hid, date: c.day, toUserId: habitById(c.hid).userId, fromUserId: me().id, emoji: emoji, text: text });
    saveData(); closeSheet(); render();
    if (!remove) toast('Sent ' + emoji, 'good');
    api('encourage', { habitId: c.hid, date: c.day, emoji: emoji, text: text }).catch(function (e) { toast(e.message, 'bad'); refresh(true); });
  }

  // ------------------------------------------------------------ person page
  function overlayTitle() {
    if (!S.overlay) return '';
    if (S.overlay.type === 'person') return userName(S.overlay.id) === 'You' ? me().name : userName(S.overlay.id);
    if (S.overlay.type === 'settings') return 'Settings';
    return '';
  }
  function renderOverlay() {
    if (S.overlay.type === 'settings') return viewSettings();
    return viewPerson(S.overlay.id);
  }
  function viewPerson(uid) {
    var t = today(), m = C.monthOf(t);
    var hs = D().habits.filter(function (h) { return h.userId === uid && !h.archived; });
    var html = '<div class="person-hero"><span class="avatar big" style="background:' + colourFor(uid) + '">' + initials(userName(uid) === 'You' ? me().name : userName(uid)) + '</span>' +
      '<div><h2>' + esc(uid === me().id ? me().name : userName(uid)) + '</h2><p class="muted small">' + (uid === me().id ? 'This is how you look to yourself' : isMentor() ? 'You are their mentor, so you see everything' : 'Showing what they share with you') + '</p></div></div>';
    html += '<h3 class="section-title">Habits</h3>';
    html += hs.length ? hs.map(function (h) {
      var by = idx()[h.id], s = C.currentStreak(h, by, t);
      var ms = C.ratio(C.habitStats(h, by, C.monthStart(m), C.monthEnd(m), t));
      return '<section class="card habit-card"><div class="hc-top"><span class="emoji">' + esc(h.emoji) + '</span><div class="hc-name"><b>' + esc(h.name) + (h.shareWith === 'all' ? '' : ' <small class="muted">🔒</small>') + '</b><small class="muted">' + esc(C.scheduleText(h)) + '</small></div>' +
        '<div class="hc-stats"><b>' + pct(ms) + '</b><small class="muted">' + esc(C.monthName(m).slice(0, 3)) + '</small></div><div class="hc-stats"><b>' + (s.n ? '🔥' + s.n : '–') + '</b><small class="muted">streak</small></div></div>' + heatmap(h, 16) + recentComments(h) + '</section>';
    }).join('') : '<p class="muted">No habits shared with you.</p>';

    var goals = sortGoals(D().goals.filter(function (g) { return g.userId === uid && !g.archived && g.year === +t.slice(0, 4); }));
    if (goals.length) html += '<h3 class="section-title">' + t.slice(0, 4) + ' goals</h3>' + goals.map(function (g) { return goalCard(g, false); }).join('');
    if (isMentor() && uid !== me().id) {
      var missing = C.CATEGORIES.filter(function (c) { return !goals.some(function (g) { return g.category === c.id; }); });
      if (missing.length) html += '<p class="muted small">No ' + t.slice(0, 4) + ' goal yet for: ' + missing.map(function (c) { return c.emoji + ' ' + esc(c.name); }).join(', ') + '</p>';
    }
    var rocks = D().rocks.filter(function (r) { return r.userId === uid && r.month === m; });
    if (rocks.length) html += '<h3 class="section-title">' + esc(C.monthName(m)) + ' rocks</h3><section class="card">' + rocks.map(function (r) { return rockRow(r, false); }).join('') + '</section>';
    var fv = D().finance[uid];
    if (fv && uid !== me().id) html += '<h3 class="section-title">Money' + (fv.bankLinked ? ' <span class="muted small">🏦 from their bank</span>' : '') + '</h3>' + moneySummaryCard(fv, uid);
    html += '<button class="btn wide" data-act="personReport" data-id="' + esc(uid) + '">' + (isMentor() ? 'Report and monthly note' : 'View ' + esc(C.monthName(m)) + ' report') + '</button>';
    return html;
  }
  function sortGoals(list) {
    var order = C.CATEGORIES.map(function (c) { return c.id; });
    return list.slice().sort(function (a, b) {
      var x = order.indexOf(a.category), y = order.indexOf(b.category);
      return (x < 0 ? 99 : x) - (y < 0 ? 99 : y);
    });
  }
  function recentComments(h) {
    var cs = D().checks.filter(function (c) { return c.habitId === h.id && c.comment; }).sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 3);
    if (!cs.length) return '';
    return '<div class="comments">' + cs.map(function (c) { return '<div><span class="muted small">' + dayShort(c.date) + '</span> ' + esc(c.comment) + '</div>'; }).join('') + '</div>';
  }
  function heatmap(h, weeks) {
    var t = today();
    if (h.createdAt && h.createdAt <= t) weeks = Math.max(1, Math.min(weeks, C.daysBetween(C.mondayOf(h.createdAt), C.mondayOf(t)) / 7 + 1));
    var start = C.addDays(C.mondayOf(t), -7 * (weeks - 1)), end = C.addDays(C.mondayOf(t), 6);
    var by = idx()[h.id] || {}, cells = '';
    for (var d = start; d <= end; d = C.addDays(d, 1)) {
      var cls;
      if (d > t || d < h.createdAt) cls = 'x';
      else {
        var st = by[d] ? by[d].status : '';
        if (st) cls = st;
        else if (C.isFlexible(h) || !C.isDue(h, d)) cls = 'off';
        else cls = d === t ? 'off' : 'blank';
      }
      cells += '<i class="hm-' + cls + '" title="' + dayShort(d) + '"></i>';
    }
    return '<div class="heatmap" style="grid-template-columns:repeat(' + weeks + ',1fr);max-width:' + (weeks * 20) + 'px">' + cells + '</div>';
  }

  // ------------------------------------------------------------ GOALS
  function viewGoals() {
    var t = today(), y = +t.slice(0, 4), m = C.monthOf(t), dom = +t.slice(8, 10);
    var years = [y];
    if (+t.slice(5, 7) >= 10 || myGoals(y + 1).length) years.push(y + 1);
    var gy = S.goalsYear && years.indexOf(S.goalsYear) >= 0 ? S.goalsYear : y;
    S.goalsYear = gy;
    var html = '<h2 class="page-title">Goals and rocks</h2>';
    if (years.length > 1) html += '<div class="seg full">' + years.map(function (x) { return '<button class="' + (x === gy ? 'on' : '') + '" data-act="goalsYear" data-v="' + x + '">' + x + '</button>'; }).join('') + '</div>';
    var goals = myGoals(gy);
    var covered = C.CATEGORIES.filter(function (c) { return goals.some(function (g) { return g.category === c.id; }); }).length;
    html += '<section class="card cat-summary"><div class="cat-dots">' + C.CATEGORIES.map(function (c) {
      var has = goals.some(function (g) { return g.category === c.id; });
      return '<span class="cat-dot ' + (has ? 'on' : '') + '" title="' + esc(c.name) + '">' + c.emoji + '</span>';
    }).join('') + '</div><div><b>' + covered + ' of 5 areas</b> have a ' + gy + ' goal' +
      (covered < 5 ? '<div class="muted small">' + (gy > y ? 'Get ahead: set them now so they are ready on 1 January.' : 'Aim for at least one goal in every area.') + '</div>' : '<div class="muted small">Every area is covered. 🙌</div>') + '</div></section>';
    C.CATEGORIES.forEach(function (c) {
      var list = goals.filter(function (g) { return g.category === c.id; });
      html += '<h3 class="section-title cat-title">' + c.emoji + ' ' + esc(c.name) + '</h3>';
      html += list.map(function (g) { return goalCard(g, true); }).join('');
      html += '<button class="btn add ' + (list.length ? 'slim' : 'needs') + '" data-act="newGoal" data-y="' + gy + '" data-c="' + c.id + '">' + IC.plus + (list.length ? ' Another ' + esc(c.name) + ' goal' : ' Add a ' + esc(c.name) + ' goal') + '</button>';
    });
    var other = goals.filter(function (g) { return C.CATEGORIES.every(function (c) { return c.id !== g.category; }); });
    if (other.length) html += '<h3 class="section-title">🎯 Other</h3>' + other.map(function (g) { return goalCard(g, true); }).join('');

    var lm = C.addMonths(m, -1), nm = C.addMonths(m, 1);
    if (dom <= 10 && D().rocks.some(function (r) { return r.userId === me().id && r.month === lm; })) html += rocksSection(lm, 'Wrap up last month');
    html += rocksSection(m, null);
    if (dom >= 20) html += rocksSection(nm, 'Plan ahead');
    return html;
  }
  function goalCard(g, mine) {
    var t = today(), m = C.monthOf(t), lm = C.addMonths(m, -1), dom = +t.slice(8, 10);
    var gp = g.target ? Math.min(1, g.progress / g.target) : null;
    var linked = (g.linkedHabitIds || []).map(habitById).filter(Boolean);
    var cat = C.categoryOf(g.category);
    var html = '<section class="card goal-card"><div class="goal-top"><div>' + (mine ? '' : '<div class="eyebrow">' + cat.emoji + ' ' + esc(cat.name) + '</div>') + '<div class="goal-title">' + esc(g.title) + '</div>' + (g.why ? '<div class="muted small">' + esc(g.why) + '</div>' : '') + '</div>' +
      (mine ? '<button class="icon-btn" data-act="editGoal" data-id="' + g.id + '" aria-label="Edit goal">' + IC.edit + '</button>' : '') + '</div>';
    if (g.target) {
      html += barHTML(gp, '', g.year === +t.slice(0, 4) ? g.pace : null) +
        '<div class="goal-nums"><span><b>' + C.thousands(g.progress) + '</b> of ' + C.thousands(g.target) + ' ' + esc(g.unit) + '</span><span>' + pct(gp) + '</span></div>' +
        '<div class="small">' + paceText(g) + (g.fromHabits ? ' <span class="muted">(' + C.thousands(g.fromHabits) + ' from habits)</span>' : '') + '</div>';
    }
    if (linked.length) html += '<div class="linked">' + linked.map(function (h) { return '<span class="tag">' + esc(h.emoji + ' ' + h.name) + '</span>'; }).join('') + '</div>';
    if (mine && g.year === +t.slice(0, 4)) {
      if (dom <= 10 && (g.createdAt || '').slice(0, 10) < C.monthStart(m)) html += statusRow(g, lm);
      html += statusRow(g, m);
      if (g.target) html += '<button class="btn small-btn" data-act="addProgress" data-id="' + g.id + '">' + IC.plus + ' Log progress</button>';
    } else if (!mine) {
      var st = D().goalStatus.filter(function (s) { return s.goalId === g.id && (s.month === m || s.month === lm); }).sort(function (a, b) { return a.month < b.month ? 1 : -1; })[0];
      if (st && st.status) html += '<div class="small">' + esc(C.monthName(st.month)) + ': <span class="gs gs-' + st.status + '">' + GS[st.status] + '</span></div>';
    }
    return html + '</section>';
  }
  var GS = { on: 'On track', risk: 'At risk', off: 'Off track' };
  function statusRow(g, month) {
    var s = D().goalStatus.filter(function (x) { return x.goalId === g.id && x.month === month; })[0];
    var cur = s ? s.status : '';
    return '<div class="status-row ' + (!cur && month < C.monthOf(today()) ? 'needs' : '') + '"><span class="small">' + esc(C.monthName(month)) + '</span><div class="seg mini">' +
      ['on', 'risk', 'off'].map(function (k) {
        return '<button class="gs-' + k + (cur === k ? ' on' : '') + '" data-act="goalStatus" data-id="' + g.id + '" data-m="' + month + '" data-v="' + k + '">' + GS[k] + '</button>';
      }).join('') + '</div></div>';
  }
  function rocksSection(month, label) {
    var rocks = D().rocks.filter(function (r) { return r.userId === me().id && r.month === month; });
    var html = '<h3 class="section-title">🪨 ' + esc(C.monthName(month)) + ' rocks' + (label ? ' <span class="muted small">' + label + '</span>' : '') + '</h3><section class="card">';
    html += rocks.length ? rocks.map(function (r) { return rockRow(r, true); }).join('') : '<p class="muted small">Rocks are up to 3 focus items for the month, to catch up on a habit or push a goal along.</p>';
    if (rocks.length < 3 && month >= C.monthOf(today())) html += '<button class="btn add inline" data-act="newRock" data-m="' + month + '">' + IC.plus + ' Add a rock (' + (3 - rocks.length) + ' left)</button>';
    return html + '</section>';
  }
  var RR = { done: 'Done', partly: 'Partly', missed: 'Missed' };
  function rockRow(r, mine) {
    var g = r.goalId ? goalById(r.goalId) : null;
    var html = '<div class="rock"><div class="rock-top"><div><b>' + esc(r.title) + '</b>' + (g ? '<div class="muted small">🎯 ' + esc(g.title) + '</div>' : '') + (r.note ? '<div class="muted small">' + esc(r.note) + '</div>' : '') + '</div>' +
      (mine ? '<button class="icon-btn" data-act="editRock" data-id="' + r.id + '" aria-label="Edit rock">' + IC.edit + '</button>' : '') + '</div>';
    if (mine && r.month <= C.monthOf(today())) {
      html += '<div class="seg mini">' + ['done', 'partly', 'missed'].map(function (k) {
        return '<button class="rr-' + k + (r.result === k ? ' on' : '') + '" data-act="rockResult" data-id="' + r.id + '" data-v="' + k + '">' + RR[k] + '</button>';
      }).join('') + '</div>';
    } else if (r.result) html += '<span class="gs rr-' + r.result + '">' + RR[r.result] + '</span>';
    return html + '</div>';
  }
  function openGoalEditor(id, year, cat) {
    var g = id ? goalById(id) : null;
    var current = g ? g.category : cat || '';
    showSheet('<h2>' + (g ? 'Edit goal' : 'New ' + year + ' goal') + '</h2>' +
      '<div class="field"><span>Area</span><div class="cat-pick" id="gl-cat">' + C.CATEGORIES.map(function (c) {
        return '<button type="button" class="' + (current === c.id ? 'on' : '') + '" data-act="pickCat" data-c="' + c.id + '">' + c.emoji + ' ' + esc(c.name) + '</button>';
      }).join('') + '</div></div>' +
      '<label class="field"><span>Goal</span><input id="gl-title" maxlength="100" placeholder="e.g. Run a half marathon" value="' + esc(g ? g.title : '') + '"></label>' +
      '<label class="field"><span>Why it matters (optional)</span><input id="gl-why" maxlength="300" placeholder="Your reason, for the tough days" value="' + esc(g ? g.why : '') + '"></label>' +
      '<div class="row2"><label class="field"><span>Target (optional)</span><input id="gl-target" type="number" inputmode="decimal" min="0" step="any" placeholder="e.g. 1000" value="' + (g && g.target ? g.target : '') + '"></label>' +
      '<label class="field"><span>Unit</span><input id="gl-unit" maxlength="20" placeholder="km" value="' + esc(g ? g.unit : '') + '"></label></div>' +
      '<label class="field"><span>Progress so far, not counting linked habits</span><input id="gl-manual" type="number" inputmode="decimal" step="any" value="' + (g ? g.manualProgress : 0) + '"></label>' +
      '<small class="hint">To count a habit towards this goal, edit the habit and pick this goal.</small>' +
      '<div class="field"><span>Who can see this goal?</span>' + sharePicker(g ? g.shareWith : undefined, false) + '</div>' +
      '<div class="sheet-actions">' + (g ? '<button class="btn ghost danger" data-act="archiveGoal" data-id="' + g.id + '">Remove</button>' : '') +
      '<button class="btn primary" data-act="saveGoal" data-id="' + (g ? g.id : '') + '" data-y="' + (g ? g.year : year) + '">' + (g ? 'Save' : 'Add goal') + '</button></div>');
  }
  function saveGoal(btn) {
    var root = document.getElementById('sheet');
    var catBtn = root.querySelector('#gl-cat .on');
    if (!catBtn) return toast('Pick an area for this goal', 'bad');
    var share = readShare(root);
    if (share === undefined) return;
    var goal = {
      id: btn.getAttribute('data-id') || undefined, year: +btn.getAttribute('data-y'), category: catBtn.getAttribute('data-c'),
      title: root.querySelector('#gl-title').value, why: root.querySelector('#gl-why').value,
      target: root.querySelector('#gl-target').value, unit: root.querySelector('#gl-unit').value,
      manualProgress: root.querySelector('#gl-manual').value, shareWith: share
    };
    busy(btn, true);
    api('saveGoal', { goal: goal }).then(function () { closeSheet(); toast('Goal saved', 'good'); return refresh(true); })
      .catch(function (e) { busy(btn, false); toast(e.message, 'bad'); });
  }
  function openProgress(id) {
    var g = goalById(id);
    showSheet('<h2>Log progress</h2><p class="muted">' + esc(g.title) + ': ' + C.thousands(g.progress) + ' of ' + C.thousands(g.target) + ' ' + esc(g.unit) + '</p>' +
      '<label class="field"><span>Add how many ' + esc(g.unit || '') + '?</span><input id="pg-add" type="number" inputmode="decimal" step="any" placeholder="e.g. 5"></label>' +
      '<div class="sheet-actions"><button class="btn primary" data-act="saveProgress" data-id="' + id + '">Add</button></div>');
    setTimeout(function () { var i = document.getElementById('pg-add'); if (i) i.focus(); }, 300);
  }
  function saveProgress(btn) {
    var g = goalById(btn.getAttribute('data-id')), add = Number(document.getElementById('pg-add').value);
    if (!add) return toast('Enter an amount', 'bad');
    busy(btn, true);
    api('saveGoal', { goal: { id: g.id, title: g.title, why: g.why, target: g.target, unit: g.unit, manualProgress: g.manualProgress + add, shareWith: g.shareWith } })
      .then(function () {
        g.manualProgress += add; g.progress += add; saveData(); closeSheet(); render();
        if (g.target && g.progress >= g.target && g.progress - add < g.target) { confetti(); toast('Goal reached! 🏁', 'good'); } else toast('Progress logged', 'good');
        refresh(true);
      }).catch(function (e) { busy(btn, false); toast(e.message, 'bad'); });
  }
  function openRockEditor(id, month) {
    var r = id ? D().rocks.filter(function (x) { return x.id === id; })[0] : null;
    var m = r ? r.month : month;
    var goals = myGoals(+m.slice(0, 4));
    showSheet('<h2>' + (r ? 'Edit rock' : 'New ' + C.monthName(m) + ' rock') + '</h2>' +
      '<label class="field"><span>Rock</span><input id="rk-title" maxlength="100" placeholder="e.g. Gym 12 times this month" value="' + esc(r ? r.title : '') + '"></label>' +
      (goals.length ? '<label class="field"><span>Helps with a yearly goal?</span><select id="rk-goal"><option value="">None</option>' + goals.map(function (g) {
        return '<option value="' + g.id + '" ' + (r && r.goalId === g.id ? 'selected' : '') + '>' + esc(g.title) + '</option>';
      }).join('') + '</select></label>' : '') +
      '<label class="field"><span>Note (optional)</span><input id="rk-note" maxlength="300" value="' + esc(r ? r.note : '') + '"></label>' +
      '<div class="field"><span>Who can see this rock?</span>' + sharePicker(r ? r.shareWith : undefined, false) + '</div>' +
      '<small class="hint">Only rocks shared with everyone count for the Rock Star award.</small>' +
      '<div class="sheet-actions">' + (r ? '<button class="btn ghost danger" data-act="deleteRock" data-id="' + r.id + '">Delete</button>' : '') +
      '<button class="btn primary" data-act="saveRock" data-id="' + (r ? r.id : '') + '" data-m="' + m + '">' + (r ? 'Save' : 'Add rock') + '</button></div>');
  }
  function saveRock(btn) {
    var root = document.getElementById('sheet');
    var share = readShare(root);
    if (share === undefined) return;
    var id = btn.getAttribute('data-id');
    var existing = id ? D().rocks.filter(function (x) { return x.id === id; })[0] : null;
    var rock = {
      id: id || undefined, month: btn.getAttribute('data-m'), title: root.querySelector('#rk-title').value,
      goalId: root.querySelector('#rk-goal') ? root.querySelector('#rk-goal').value : '', note: root.querySelector('#rk-note').value,
      result: existing ? existing.result : '', shareWith: share
    };
    busy(btn, true);
    api('saveRock', { rock: rock }).then(function () { closeSheet(); toast('Rock saved', 'good'); return refresh(true); })
      .catch(function (e) { busy(btn, false); toast(e.message, 'bad'); });
  }
  function setRockResult(id, v) {
    var r = D().rocks.filter(function (x) { return x.id === id; })[0];
    var next = r.result === v ? '' : v;
    var prev = r.result;
    r.result = next; saveData(); render();
    if (next === 'done') { confetti(); toast('Rock smashed! 🪨', 'good'); }
    api('saveRock', { rock: { id: r.id, title: r.title, goalId: r.goalId, note: r.note, result: next, shareWith: r.shareWith } })
      .catch(function (e) { r.result = prev; saveData(); render(); toast(e.message, 'bad'); });
  }
  function setGoalStatus(goalId, month, v) {
    var list = D().goalStatus, s = list.filter(function (x) { return x.goalId === goalId && x.month === month; })[0];
    var next = s && s.status === v ? '' : v;
    if (s) s.status = next; else list.push({ id: goalId + '|' + month, goalId: goalId, userId: me().id, month: month, status: next, note: '' });
    saveData(); render();
    api('saveGoalStatus', { goalId: goalId, month: month, status: next }).catch(function (e) { toast(e.message, 'bad'); refresh(true); });
  }

  // ------------------------------------------------------------ MONEY
  function viewMoney() {
    var t = today(), fv = D().finance[me().id] || { mode: 'exact', entries: [] }, mine = me();
    var linked = !!D().bank;
    var thisWeek = C.mondayOf(t);
    var weeks = [0, 1, 2, 3, 4].map(function (i) { return C.addDays(thisWeek, -7 * i); });
    var ws = S.moneyWeek && weeks.indexOf(S.moneyWeek) >= 0 ? S.moneyWeek : thisWeek;
    S.moneyWeek = ws;
    var entry = fv.entries.filter(function (e) { return e.weekStart === ws; })[0] || {};
    var html = '<h2 class="page-title">Money</h2>' + bankCard();
    html += '<section class="card"><h3>' + (linked ? 'Weekly figures' : 'Weekly check in') + '</h3><div class="chips scroll">' + weeks.map(function (w, i) {
      var has = fv.entries.some(function (e) { return e.weekStart === w; });
      return '<button class="chip ' + (w === ws ? 'on' : '') + '" data-act="moneyWeek" data-w="' + w + '">' + (i === 0 ? 'This week' : i === 1 ? 'Last week' : 'w/c ' + dayShort(w).slice(4)) + (has ? ' ✓' : '') + '</button>';
    }).join('') + '</div><p class="muted small">Week starting ' + dayLong(ws) +
      (entry.source === 'bank' ? '. <b>🏦 Filled in from your bank.</b> Saving here replaces it with your own figures for this week.' : linked && entry.weekStart ? '. You typed these figures, so the bank link leaves this week alone.' : '') + '</p>' +
      '<div class="row2"><label class="field"><span>Savings balance</span><div class="money-input"><i>$</i><input id="mn-sav" type="number" inputmode="decimal" step="any" value="' + (entry.savings === null || entry.savings === undefined ? '' : entry.savings) + '"></div></label>' +
      '<label class="field"><span>Spent this week</span><div class="money-input"><i>$</i><input id="mn-spend" type="number" inputmode="decimal" min="0" step="any" value="' + (entry.spending === null || entry.spending === undefined ? '' : entry.spending) + '"></div></label></div>' +
      '<button class="btn primary wide" data-act="saveMoney">Save week</button></section>';

    html += moneySummaryCard(fv, me().id);
    if (fv.entries.length >= 2) {
      html += '<section class="card"><h3>Last 16 weeks</h3><div class="chart-box"><canvas id="ch-money"></canvas></div></section>';
      queueMoneyChart('ch-money', fv);
    }
    if (fv.entries.length) {
      html += '<section class="card"><h3>History</h3><table class="tbl"><tr><th>Week of</th><th class="num">Savings</th><th class="num">Spent</th></tr>' +
        fv.entries.slice(-10).reverse().map(function (e) {
          var over = mine.weeklyLimit && e.spending > mine.weeklyLimit;
          return '<tr><td>' + dayShort(e.weekStart) + (e.source === 'bank' ? ' <span title="From your bank">🏦</span>' : '') + '</td><td class="num">' + C.money(e.savings) + '</td><td class="num ' + (over ? 'bad' : '') + '">' + C.money(e.spending) + '</td></tr>';
        }).join('') + '</table></section>';
    }
    var sharers = otherMentees().filter(function (u) { return D().finance[u.id]; });
    if (sharers.length) {
      html += '<h3 class="section-title">Shared with you</h3>' + sharers.map(function (u) {
        return '<button class="card link-card" data-act="openPerson" data-id="' + esc(u.id) + '"><span class="avatar sm" style="background:' + colourFor(u.id) + '">' + initials(u.name) + '</span><b>' + esc(u.name) + '</b><span class="muted small">' + (D().finance[u.id].mode === 'exact' ? 'Exact amounts' : 'Trends only') + ' ›</span></button>';
      }).join('');
    }
    var share = mine.financeShare || {};
    html += '<section class="card"><h3>Targets and sharing</h3><div class="row2"><label class="field"><span>Weekly spending limit</span><div class="money-input"><i>$</i><input id="fs-limit" type="number" inputmode="decimal" min="0" step="any" value="' + (mine.weeklyLimit === null ? '' : mine.weeklyLimit) + '"></div></label>' +
      '<label class="field"><span>Savings goal</span><div class="money-input"><i>$</i><input id="fs-goal" type="number" inputmode="decimal" min="0" step="any" value="' + (mine.savingsGoal === null ? '' : mine.savingsGoal) + '"></div></label></div>' +
      '<label class="field"><span>Savings goal date</span><input id="fs-date" type="date" value="' + esc(mine.savingsGoalDate || '') + '"></label>' +
      (otherMentees().length || mentorUser() ? '<div class="field"><span>Who can see your money?</span>' + otherMentees().map(function (u) {
        var v = share[u.id] || '';
        return '<div class="share-row"><span>' + esc(u.name) + '</span><select data-share-user="' + esc(u.id) + '">' +
          [['', 'Hidden'], ['trend', 'Trends only'], ['exact', 'Exact amounts']].map(function (o) { return '<option value="' + o[0] + '" ' + (v === o[0] ? 'selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>';
      }).join('') + '<small class="hint">Trends only shows % changes and how you did against your limit, never dollar amounts.</small>' +
      (mentorUser() ? '<small class="hint">👀 Your mentor, ' + esc(mentorUser().name) + ', can always see exact amounts.</small>' : '') + '</div>' : '') +
      '<button class="btn wide" data-act="saveMoneySettings">Save targets and sharing</button></section>';
    return html;
  }
  function timeAgo(iso) {
    if (!iso) return 'never';
    var mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
    if (mins < 2) return 'just now';
    if (mins < 60) return mins + ' minutes ago';
    if (mins < 60 * 24) return plural(Math.round(mins / 60), 'hour', 'hours') + ' ago';
    return plural(Math.round(mins / 1440), 'day', 'days') + ' ago';
  }
  function bankCard() {
    var b = D().bank;
    if (!b) {
      if (!S.bankOpen) { try { S.bankOpen = sessionStorage.getItem(P + 'bankOpen') === '1'; } catch (e) { /* ignore */ } }
      if (!S.bankOpen) return '<button class="card nudge-card soft" data-act="bankOpen"><span class="nudge-emoji">🏦</span><span><b>Link your bank (optional)</b><small>Fill in savings and spending automatically</small></span><span class="chev">›</span></button>';
      return '<section class="card bank"><h3>🏦 Link your bank</h3>' +
        '<p class="small">Nudge uses <b>Akahu</b>, a New Zealand open banking service, to read your balances and spending every few hours. It is read only, so nothing can move your money.</p>' +
        '<ol class="steps small"><li>Go to <a href="https://my.akahu.nz" target="_blank" rel="noopener">my.akahu.nz</a>, sign up and connect your bank.</li>' +
        '<li>Open <b>Developers</b> and create a <b>personal app</b>.</li><li>Copy its <b>App ID Token</b> and <b>User Access Token</b> into the boxes below.</li></ol>' +
        '<label class="field"><span>App ID Token</span><input id="bk-app" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="app_token_…"' + (DEMO ? ' value="app_token_demo"' : '') + '></label>' +
        '<label class="field"><span>User Access Token</span><input id="bk-user" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="user_token_…"' + (DEMO ? ' value="user_token_demo"' : '') + '></label>' +
        '<p class="hint">Your codes are kept in the group\'s Apps Script, which the app admin could technically read. You can unlink here, or revoke access at my.akahu.nz, at any time.</p>' +
        (DEMO ? '<p class="hint">Demo: the codes are filled in for you and a pretend bank is used.</p>' : '') +
        '<div class="sheet-actions"><button class="btn ghost" data-act="bankClose">Not now</button><button class="btn primary" data-act="bankConnect">Connect</button></div></section>';
    }
    var acct = function (group, a, on) {
      return '<label class="acct"><input type="checkbox" data-bank="' + group + '" value="' + esc(a.id) + '" ' + (on ? 'checked' : '') + '><span>' + esc(a.name) +
        '<small>' + esc([a.bank, a.type ? a.type.charAt(0) + a.type.slice(1).toLowerCase() : '', a.number ? '…' + a.number.slice(-6) : ''].filter(Boolean).join(', ')) + '</small></span><b>' + C.money(a.balance) + '</b></label>';
    };
    return '<section class="card bank"><div class="bank-top"><h3>🏦 Bank linked</h3><span class="small ' + (b.status === 'error' ? 'bad' : 'muted') + '">' +
      (b.status === 'error' ? esc(b.error || 'Last sync failed') : 'Synced ' + timeAgo(b.lastSync)) + '</span></div>' +
      '<details ' + (b.lastSync ? '' : 'open') + '><summary>Choose accounts</summary>' +
      '<p class="small"><b>Savings</b>: the balance of these is your savings figure.</p>' + b.accounts.map(function (a) { return acct('sav', a, b.savingsAccounts.indexOf(a.id) >= 0); }).join('') +
      '<p class="small"><b>Spending</b>: money out of these counts as spending. Transfers between your own accounts are left out.</p>' + b.accounts.map(function (a) { return acct('spend', a, b.spendingAccounts.indexOf(a.id) >= 0); }).join('') +
      '<button class="btn primary wide" data-act="bankSave">Save and sync</button></details>' +
      '<div class="sheet-actions"><button class="btn ghost danger" data-act="bankUnlink">Unlink</button><button class="btn" data-act="bankSync">Sync now</button></div></section>';
  }
  function bankCall(btn, action, payload, msg) {
    busy(btn, true);
    return api(action, payload).then(function (r) {
      D().bank = r.bank || null; saveData();
      toast(msg, 'good');
      S.bankOpen = false;
      try { sessionStorage.removeItem(P + 'bankOpen'); } catch (e) { /* ignore */ }
      return refresh(true);
    }).catch(function (e) {
      busy(btn, false);
      if (action === 'bankConnect') { S.drafts['bk-app'] = payload.appToken; S.drafts['bk-user'] = payload.userToken; saveDrafts(); }
      if (/UrlFetchApp|external_request/i.test(e.message)) {
        ask('Nudge needs one more Google approval', { detail: 'The app admin needs to open the Nudge Google Sheet and run Nudge > Sync linked banks now, then approve the request to connect to outside services. After that, try Connect again.', code: e.message, ok: 'OK' });
      } else ask('The bank link did not work', { detail: 'This is the exact message, which helps when asking for help:', code: e.message, ok: 'OK' });
    });
  }
  function moneySummaryCard(fv, uid) {
    var t = today(), m = C.monthOf(t);
    var sum = C.financeSummary(fv, C.monthStart(m), C.monthEnd(m));
    var thisWeek = fv.entries.filter(function (e) { return e.weekStart === C.mondayOf(t); })[0];
    var html = '<section class="card money-sum">';
    if (fv.mode === 'exact') {
      var last = fv.entries.filter(function (e) { return e.savings !== null; }).pop();
      html += '<div class="stat-grid"><div><small class="muted">Savings</small><b>' + C.money(last ? last.savings : null) + '</b></div>' +
        '<div><small class="muted">This week spent</small><b class="' + (thisWeek && fv.weeklyLimit && thisWeek.spending > fv.weeklyLimit ? 'bad' : '') + '">' + C.money(thisWeek ? thisWeek.spending : null) + '</b>' + (fv.weeklyLimit ? '<small class="muted">of ' + C.money(fv.weeklyLimit) + '</small>' : '') + '</div>' +
        '<div><small class="muted">' + esc(C.monthName(m)) + ' change</small><b class="' + (sum.change > 0 ? 'good' : sum.change < 0 ? 'bad' : '') + '">' + (sum.change === null ? '–' : (sum.change >= 0 ? '+' : '') + C.money(sum.change)) + '</b></div></div>';
      if (fv.weeklyLimit && thisWeek) html += '<div class="small muted">Spending this week</div>' + barHTML(thisWeek.spending / fv.weeklyLimit, thisWeek.spending > fv.weeklyLimit ? 'over' : '');
      if (fv.savingsGoal) html += '<div class="small muted" style="margin-top:10px">Savings goal: ' + C.money(fv.savingsGoal) + (fv.savingsGoalDate ? ' by ' + dayShort(fv.savingsGoalDate) + ' ' + fv.savingsGoalDate.slice(0, 4) : '') + '</div>' + barHTML(last ? last.savings / fv.savingsGoal : 0, 'good');
    } else {
      var lastT = fv.entries[fv.entries.length - 1];
      html += '<div class="stat-grid"><div><small class="muted">Savings last week</small><b>' + (lastT && lastT.savingsChangePct !== null ? (lastT.savingsChangePct >= 0 ? '+' : '') + Math.round(lastT.savingsChangePct * 10) / 10 + '%' : '–') + '</b></div>' +
        '<div><small class="muted">Spending vs limit</small><b class="' + (lastT && lastT.spendPct > 100 ? 'bad' : '') + '">' + (lastT && lastT.spendPct !== null ? lastT.spendPct + '%' : '–') + '</b></div>' +
        '<div><small class="muted">Savings goal</small><b>' + (fv.goalPct !== null ? fv.goalPct + '%' : '–') + '</b></div></div>';
      if (fv.goalPct !== null) html += barHTML(fv.goalPct / 100, 'good');
      if (fv.entries.length >= 2) {
        var id = 'ch-trend-' + uid;
        html += '<div class="chart-box short"><canvas id="' + id + '"></canvas></div>';
        queueTrendChart(id, fv);
      }
    }
    if (fv.mode === 'exact' && uid !== me().id && fv.entries.length >= 2) {
      var cid = 'ch-money-' + uid;
      html += '<div class="chart-box short"><canvas id="' + cid + '"></canvas></div>';
      queueMoneyChart(cid, fv);
    }
    if (!fv.entries.length) html += '<p class="muted small">No weekly entries yet.</p>';
    return html + '</section>';
  }
  function saveMoney(btn) {
    var sav = document.getElementById('mn-sav').value, sp = document.getElementById('mn-spend').value;
    busy(btn, true);
    api('saveFinance', { weekStart: S.moneyWeek, savings: sav, spending: sp }).then(function () {
      var fv = D().finance[me().id] = D().finance[me().id] || { mode: 'exact', entries: [] };
      if (!fv.entries) fv.entries = [];
      fv.entries = fv.entries.filter(function (e) { return e.weekStart !== S.moneyWeek; });
      if (sav !== '' || sp !== '') fv.entries.push({ weekStart: S.moneyWeek, savings: sav === '' ? null : Number(sav), spending: sp === '' ? null : Number(sp), source: 'manual' });
      fv.entries.sort(function (a, b) { return a.weekStart < b.weekStart ? -1 : 1; });
      saveData(); render();
      var lim = me().weeklyLimit;
      toast(lim && sp !== '' && Number(sp) <= lim ? 'Saved. Under your limit, nice! 💪' : 'Week saved', 'good');
    }).catch(function (e) { busy(btn, false); toast(e.message, 'bad'); });
  }
  function saveMoneySettings(btn) {
    var share = {};
    document.querySelectorAll('[data-share-user]').forEach(function (s) { if (s.value) share[s.getAttribute('data-share-user')] = s.value; });
    busy(btn, true);
    api('saveFinanceSettings', {
      weeklyLimit: document.getElementById('fs-limit').value, savingsGoal: document.getElementById('fs-goal').value,
      savingsGoalDate: document.getElementById('fs-date').value, financeShare: share
    }).then(function (r) { D().me = r.me; saveData(); toast('Saved', 'good'); refresh(true); })
      .catch(function (e) { busy(btn, false); toast(e.message, 'bad'); });
  }

  // ------------------------------------------------------------ INSIGHTS
  function viewInsights() {
    var segs = isMentor() ? [['group', 'Group'], ['report', 'Reports']] : [['me', 'Me'], ['group', 'Group'], ['report', 'Reports']];
    if (isMentor() && S.insights === 'me') S.insights = 'group';
    var html = '<h2 class="page-title">Insights</h2><div class="seg full">' + segs.map(function (o) {
      return '<button class="' + (S.insights === o[0] ? 'on' : '') + '" data-act="insights" data-v="' + o[0] + '">' + o[1] + '</button>';
    }).join('') + '</div>';
    if (S.insights === 'group') return html + insightsGroup();
    if (S.insights === 'report') return html + insightsReport();
    return html + insightsMe();
  }
  function weekRanges(n) {
    var mon = C.mondayOf(today()), out = [];
    for (var i = n - 1; i >= 0; i--) { var s = C.addDays(mon, -7 * i); out.push([s, C.addDays(s, 6)]); }
    return out;
  }
  function insightsMe() {
    var t = today(), hs = myHabits();
    if (!hs.length) return '<p class="muted">Add some habits and your charts will appear here.</p>';
    var weeks = weekRanges(12);
    var series = weeks.map(function (w) {
      var p = C.ratio(C.combine(hs.map(function (h) { return C.habitStats(h, idx()[h.id], w[0], w[1], t); })));
      return p === null ? null : Math.round(p * 100);
    });
    var html = '<section class="card"><h3>Weekly completion</h3><div class="chart-box"><canvas id="ch-me"></canvas></div></section>';
    S.pendingCharts.push({ id: 'ch-me', config: lineConfig(weeks.map(function (w) { return dayShort(w[0]).slice(4); }), [{ label: 'You', data: series, color: '#F76707' }], true) });
    var m = C.monthOf(t);
    html += '<h3 class="section-title">Habit by habit</h3>' + hs.map(function (h) {
      var by = idx()[h.id], s = C.currentStreak(h, by, t);
      var ms = C.ratio(C.habitStats(h, by, C.monthStart(m), C.monthEnd(m), t));
      var best = C.longestStreak(h, by, C.addDays(t, -400), t, t);
      return '<section class="card habit-card"><div class="hc-top"><span class="emoji">' + esc(h.emoji) + '</span><div class="hc-name"><b>' + esc(h.name) + '</b><small class="muted">' + esc(C.scheduleText(h)) + '</small></div>' +
        '<div class="hc-stats"><b>' + pct(ms) + '</b><small class="muted">' + C.monthName(m).slice(0, 3) + '</small></div>' +
        '<div class="hc-stats"><b>' + (s.n ? '🔥' + s.n : '–') + '</b><small class="muted">now</small></div>' +
        (best !== null ? '<div class="hc-stats"><b>' + best + '</b><small class="muted">best</small></div>' : '') + '</div>' + heatmap(h, 20) + '</section>';
    }).join('') + '<div class="legend"><span><i class="hm-done"></i>Done</span><span><i class="hm-fail"></i>Fail</span><span><i class="hm-skip"></i>Skip</span><span><i class="hm-blank"></i>Blank</span></div>';
    return html;
  }
  function insightsGroup() {
    var t = today(), weeks = weekRanges(12);
    var per = D().users.map(function (u) { return { id: u.id, name: u.id === me().id ? 'You' : u.name, data: [] }; });
    weeks.forEach(function (w) {
      var lb = C.leaderboard(D(), w[0], w[1], t);
      per.forEach(function (p) { var x = lb.filter(function (y) { return y.userId === p.id; })[0]; p.data.push(x && x.pct !== null ? Math.round(x.pct * 100) : null); });
    });
    var html = '<section class="card"><h3>Weekly completion, side by side</h3><div class="chart-box tall"><canvas id="ch-group"></canvas></div><p class="muted small">Only habits shared with everyone.</p></section>';
    S.pendingCharts.push({ id: 'ch-group', config: lineConfig(weeks.map(function (w) { return dayShort(w[0]).slice(4); }), per.map(function (p) { return { label: p.name, data: p.data, color: colourFor(p.id) }; }), true) });
    var months = [C.addMonths(C.monthOf(t), -2), C.addMonths(C.monthOf(t), -1), C.monthOf(t)];
    var mdata = months.map(function (m) { return C.leaderboard(D(), C.monthStart(m), C.monthEnd(m), t); });
    html += '<section class="card"><h3>Last 3 months</h3><div class="chart-box"><canvas id="ch-months"></canvas></div></section>';
    S.pendingCharts.push({
      id: 'ch-months', config: {
        type: 'bar',
        data: {
          labels: per.map(function (p) { return p.name; }),
          datasets: months.map(function (m, i) {
            return {
              label: C.monthName(m).slice(0, 3), backgroundColor: ['#FFD8A8', '#FFA94D', '#F76707'][i], borderRadius: 4,
              data: per.map(function (p) { var x = mdata[i].filter(function (y) { return y.userId === p.id; })[0]; return x && x.pct !== null ? Math.round(x.pct * 100) : null; })
            };
          })
        },
        options: baseOptions(true)
      }
    });
    return html;
  }
  function insightsReport() {
    var t = today(), cur = C.monthOf(t);
    var months = [];
    for (var i = 0; i < 12; i++) months.push(C.addMonths(cur, -i));
    var m = S.reportMonth || (+t.slice(8, 10) <= 10 ? C.addMonths(cur, -1) : cur);
    var people = mentees();
    var u = S.reportUser && people.some(function (x) { return x.id === S.reportUser; }) ? S.reportUser : isMentor() ? (people[0] || {}).id : me().id;
    if (!u) return '<p class="muted">No mentees yet.</p>';
    var rep = C.buildReport(D(), u, m, t);
    var html = '<div class="row2 report-pick"><label class="field"><span>Person</span><select data-change="reportUser">' + people.map(function (x) {
      return '<option value="' + esc(x.id) + '" ' + (x.id === u ? 'selected' : '') + '>' + esc(x.id === me().id ? 'Me' : x.name) + '</option>';
    }).join('') + '</select></label><label class="field"><span>Month</span><select data-change="reportMonth">' + months.map(function (x) {
      return '<option value="' + x + '" ' + (x === m ? 'selected' : '') + '>' + C.monthLabel(x) + '</option>';
    }).join('') + '</select></label></div>';
    if (u !== me().id && !isMentor()) html += '<p class="muted small">This only includes what ' + esc(userName(u)) + ' shares with you.</p>';
    if (isMentor() && (m === cur || m === C.addMonths(cur, -1))) {
      var note = (D().mentorNotes || []).filter(function (n) { return n.menteeId === u && n.month === m; })[0];
      html += '<section class="card note-card"><h3>Your note for ' + esc(userName(u)) + ', ' + esc(C.monthName(m)) + '</h3>' +
        '<textarea id="mn-note" rows="4" maxlength="2000" placeholder="What went well, what to work on, and one thing to focus on next month.">' + esc(note ? note.note : '') + '</textarea>' +
        '<small class="hint">' + esc(userName(u)) + ' sees this in their report. Nobody else in the group does.</small>' +
        '<button class="btn primary wide" data-act="saveNote" data-u="' + esc(u) + '" data-m="' + m + '">Save note</button></section>';
    }
    html += '<section class="card report">' + C.renderReport(rep) + '</section>' + (window.self === window.top ? '<button class="btn wide" data-act="print">Print or save as PDF</button>' : '');
    return html;
  }

  // ------------------------------------------------------------ charts
  function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }
  function baseOptions(percent) {
    var ink = cssVar('--muted') || '#7a6556', line = cssVar('--line') || '#eee';
    return {
      responsive: true, maintainAspectRatio: false, animation: false,
      plugins: { legend: { labels: { color: ink, boxWidth: 12, font: { size: 11 } } }, tooltip: { callbacks: percent ? { label: function (c) { return c.dataset.label + ': ' + (c.parsed.y === null ? '–' : c.parsed.y + '%'); } } : {} } },
      scales: {
        x: { ticks: { color: ink, font: { size: 10 }, maxRotation: 0, autoSkip: true }, grid: { display: false } },
        y: Object.assign({ ticks: { color: ink, font: { size: 10 } }, grid: { color: line } }, percent ? { min: 0, max: 100, ticks: { color: ink, font: { size: 10 }, callback: function (v) { return v + '%'; } } } : {})
      }
    };
  }
  function lineConfig(labels, sets, percent) {
    var o = baseOptions(percent);
    if (sets.length === 1) o.plugins.legend.display = false;
    return {
      type: 'line',
      data: { labels: labels, datasets: sets.map(function (s) { return { label: s.label, data: s.data, borderColor: s.color, backgroundColor: s.color + '22', fill: sets.length === 1, tension: 0.35, pointRadius: 2.5, spanGaps: true, borderWidth: 2.5 }; }) },
      options: o
    };
  }
  function queueMoneyChart(id, fv) {
    var e = fv.entries.slice(-16);
    var o = baseOptions(false);
    o.scales.y.ticks.callback = function (v) { return '$' + C.thousands(v); };
    o.scales.y2 = { position: 'right', grid: { display: false }, ticks: { color: cssVar('--muted'), font: { size: 10 }, callback: function (v) { return '$' + C.thousands(v); } } };
    var sets = [
      { type: 'line', label: 'Savings', data: e.map(function (x) { return x.savings; }), borderColor: '#2F9E44', backgroundColor: '#2F9E4422', yAxisID: 'y', tension: 0.3, pointRadius: 2, spanGaps: true, order: 0 },
      { type: 'bar', label: 'Spent', data: e.map(function (x) { return x.spending; }), backgroundColor: e.map(function (x) { return fv.weeklyLimit && x.spending > fv.weeklyLimit ? '#FA5252' : '#FFA94D'; }), borderRadius: 4, yAxisID: 'y2', order: 1 }
    ];
    if (fv.weeklyLimit) sets.push({ type: 'line', label: 'Limit', data: e.map(function () { return fv.weeklyLimit; }), borderColor: '#868E96', borderDash: [5, 4], pointRadius: 0, borderWidth: 1.5, yAxisID: 'y2', order: 0 });
    S.pendingCharts.push({ id: id, config: { data: { labels: e.map(function (x) { return dayShort(x.weekStart).slice(4); }), datasets: sets }, options: o } });
  }
  function queueTrendChart(id, fv) {
    var e = fv.entries.slice(-16);
    var o = baseOptions(false);
    o.scales.y.ticks.callback = function (v) { return v + '%'; };
    S.pendingCharts.push({
      id: id, config: {
        type: 'bar',
        data: {
          labels: e.map(function (x) { return dayShort(x.weekStart).slice(4); }), datasets: [{
            label: 'Spending as % of limit', data: e.map(function (x) { return x.spendPct; }), borderRadius: 4,
            backgroundColor: e.map(function (x) { return x.spendPct > 100 ? '#FA5252' : '#FFA94D'; })
          }]
        },
        options: o
      }
    });
  }
  function mountCharts() {
    var list = S.pendingCharts; S.pendingCharts = [];
    if (!window.Chart) return;
    list.forEach(function (c) {
      var el = document.getElementById(c.id);
      if (el) S.charts.push(new window.Chart(el, c.config));
    });
  }
  function destroyCharts() {
    S.charts.forEach(function (c) { try { c.destroy(); } catch (e) { /* gone */ } });
    S.charts = [];
  }

  // ------------------------------------------------------------ SETTINGS
  function viewSettings() {
    var u = me(), t = today(), mentor = isMentor();
    var hours = [];
    for (var h = 5; h <= 23; h++) hours.push(h);
    var html = '<section class="card"><h3>Your details</h3><p><b>' + esc(u.name) + '</b>' + (mentor ? ' <span class="tag">Mentor</span>' : '') + (u.isAdmin ? ' <span class="tag">Admin</span>' : '') +
      '<br><small class="muted">' + esc(D().groupName || '') + '</small></p>' +
      '<label class="field"><span>Email (for ' + (mentor ? 'your mentees\' monthly reports' : 'reminders and monthly reports') + ')</span><input id="st-email" type="email" value="' + esc(u.email || '') + '" placeholder="you@example.com"></label>' +
      (mentor ? '' : '<label class="field"><span>Evening reminder if today is not filled in</span><select id="st-hour"><option value="">Off</option>' + hours.map(function (x) {
        return '<option value="' + x + '" ' + (u.reminderHour === x ? 'selected' : '') + '>' + hourLabel(x) + '</option>';
      }).join('') + '</select></label>') +
      '<details class="pin-change"><summary>Change PIN</summary><div class="row2"><label class="field"><span>Current PIN</span><input id="st-cur" type="password" inputmode="numeric" maxlength="4"></label>' +
      '<label class="field"><span>New PIN</span><input id="st-new" type="password" inputmode="numeric" maxlength="4"></label></div></details>' +
      '<button class="btn primary wide" data-act="saveProfile">Save</button></section>';

    if (!mentor) {
      var hs = myHabits(true);
      html += '<section class="card"><h3>Your habits</h3>' + (hs.length ? hs.map(function (x) {
        return '<div class="manage-row ' + (x.archived ? 'archived' : '') + '"><span>' + esc(x.emoji + ' ' + x.name) + (x.archived ? ' <small class="muted">(archived)</small>' : '') + '</span>' +
          (x.archived ? '<button class="btn small-btn" data-act="restoreHabit" data-h="' + x.id + '">Restore</button>' : '<button class="btn small-btn" data-act="editHabit" data-h="' + x.id + '">Edit</button>') + '</div>';
      }).join('') : '<p class="muted small">No habits yet.</p>') + '<button class="btn add inline" data-act="newHabit">' + IC.plus + ' New habit</button></section>';
    }

    if (u.isAdmin || mentor) {
      html += '<section class="card"><h3>' + (u.isAdmin ? 'Groups and people (admin)' : 'Your mentees') + '</h3><div id="people-box"><p class="muted small">Loading…</p></div></section>';
      setTimeout(loadPeople, 0);
    }
    html += '<section class="card"><h3>Install on your phone</h3><p class="small"><b>iPhone:</b> open this page in Safari, tap the Share button, then <b>Add to Home Screen</b>.</p><p class="small"><b>Android:</b> open in Chrome, tap the ⋮ menu, then <b>Install app</b> or <b>Add to Home screen</b>.</p></section>';
    html += '<button class="btn wide" data-act="signOut">Sign out</button>';
    if (DEMO) html += '<button class="btn ghost danger wide" data-act="resetDemo">Reset demo data</button>';
    html += '<p class="muted small center">Nudge · ' + esc(D().groupName || '') + ' · ' + t + '</p>';
    return html;
  }
  function loadPeople() {
    var box = document.getElementById('people-box');
    if (!box) return;
    api('managePeople').then(function (r) {
      box = document.getElementById('people-box');
      if (!box) return;
      var admin = me().isAdmin;
      S.peopleGroups = r.groups;
      var html = r.groups.map(function (g) {
        var ppl = r.people.filter(function (p) { return p.groupId === g.id; })
          .sort(function (a, b) { return (a.role === 'mentor' ? 0 : 1) - (b.role === 'mentor' ? 0 : 1) || (a.active === b.active ? 0 : a.active ? -1 : 1); });
        var canRename = admin || (isMentor() && g.id === me().groupId);
        return '<div class="group-block"><div class="group-head"><b>' + esc(g.name) + '</b>' +
          (canRename ? '<button class="btn small-btn ghost" data-act="renameGroup" data-id="' + esc(g.id) + '" data-name="' + esc(g.name) + '">Rename</button>' : '') + '</div>' +
          (ppl.length ? ppl.map(function (p) {
            return '<div class="manage-row ' + (p.active ? '' : 'archived') + '"><span>' + esc(p.name) + (p.role === 'mentor' ? ' <span class="tag">Mentor</span>' : '') + (p.isAdmin ? ' <span class="tag">Admin</span>' : '') +
              (p.active ? '' : ' <small class="muted">(removed)</small>') + '<br><small class="muted">' + esc(p.email || 'No email') + '</small></span>' +
              (p.canManage ? '<span class="row-btns"><button class="btn small-btn" data-act="adminPin" data-id="' + esc(p.id) + '" data-name="' + esc(p.name) + '">Reset PIN</button>' +
                '<button class="btn small-btn ' + (p.active ? 'danger' : '') + '" data-act="adminActive" data-id="' + esc(p.id) + '" data-v="' + (p.active ? '0' : '1') + '">' + (p.active ? 'Remove' : 'Restore') + '</button></span>' : '') + '</div>';
          }).join('') : '<p class="muted small">Nobody yet.</p>') +
          (ppl.some(function (p) { return p.role === 'mentor' && p.active; }) ? '' : '<p class="small warn">No mentor yet.</p>') + '</div>';
      }).join('');
      html += '<details><summary>Add a person</summary><label class="field"><span>Name</span><input id="ad-name" maxlength="30"></label>' +
        (admin ? '<div class="row2"><label class="field"><span>Group</span><select id="ad-group">' + r.groups.map(function (g) {
          return '<option value="' + esc(g.id) + '" ' + (g.id === me().groupId ? 'selected' : '') + '>' + esc(g.name) + '</option>';
        }).join('') + '</select></label><label class="field"><span>Role</span><select id="ad-role"><option value="mentee">Mentee</option><option value="mentor">Mentor</option></select></label></div>' : '') +
        '<label class="field"><span>Email (optional)</span><input id="ad-email" type="email"></label>' +
        '<label class="field"><span>Starting PIN (4 digits, tell them privately)</span><input id="ad-pin" inputmode="numeric" maxlength="4"></label>' +
        '<button class="btn primary wide" data-act="adminAdd">Add person</button></details>';
      if (admin) html += '<details><summary>Add a group</summary><label class="field"><span>Group name</span><input id="ad-gname" maxlength="40"></label>' +
        '<small class="hint">Then add its mentor and mentees with Add a person.</small><button class="btn primary wide" data-act="addGroup">Add group</button></details>';
      box.innerHTML = html;
    }).catch(function (e) { box.innerHTML = '<p class="error">' + esc(e.message) + '</p>'; });
  }
  function saveProfile(btn) {
    var np = document.getElementById('st-new').value;
    busy(btn, true);
    api('saveProfile', { email: document.getElementById('st-email').value, reminderHour: document.getElementById('st-hour') ? document.getElementById('st-hour').value : '', currentPin: document.getElementById('st-cur').value, newPin: np })
      .then(function (r) { D().me = r.me; saveData(); busy(btn, false); toast(np ? 'Saved, and your PIN is changed' : 'Saved', 'good'); render(); })
      .catch(function (e) { busy(btn, false); toast(e.message, 'bad'); });
  }

  // ------------------------------------------------------------ sheets, toasts, confetti
  function showSheet(html) {
    var root = document.getElementById('sheet-root');
    root.innerHTML = '<div class="backdrop" data-act="closeSheet"></div><div class="sheet" id="sheet" role="dialog" aria-modal="true"><div class="grabber"></div>' + html + '</div>';
    document.body.classList.add('sheet-open');
    requestAnimationFrame(function () { root.classList.add('open'); });
  }
  function closeSheet() {
    if (S.askResolve) { var pending = S.askResolve; S.askResolve = null; pending(null); }
    var root = document.getElementById('sheet-root');
    if (!root) return;
    root.classList.remove('open');
    document.body.classList.remove('sheet-open');
    setTimeout(function () { if (!root.classList.contains('open')) root.innerHTML = ''; }, 250);
  }
  // In-app replacements for confirm() and prompt(), which some browsers and previews block.
  function ask(message, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      showSheet('<h2>' + esc(message) + '</h2>' + (opts.detail ? '<p class="muted">' + esc(opts.detail) + '</p>' : '') +
        (opts.code ? '<pre class="err-code">' + esc(opts.code) + '</pre>' : '') +
        (opts.input ? '<label class="field"><span>' + esc(opts.input) + '</span><input id="ask-input" ' + (opts.text ? 'maxlength="40"' : 'inputmode="numeric" maxlength="4"') + ' autocomplete="off" value="' + esc(opts.value || '') + '"></label>' : '') +
        '<div class="sheet-actions"><button class="btn ghost" data-act="askNo">Cancel</button><button class="btn primary' + (opts.danger ? ' btn-danger' : '') + '" data-act="askYes">' + esc(opts.ok || 'OK') + '</button></div>');
      S.askResolve = resolve;
      if (opts.input) setTimeout(function () { var i = document.getElementById('ask-input'); if (i) i.focus(); }, 300);
    });
  }
  function answerAsk(yes) {
    var r = S.askResolve, input = document.getElementById('ask-input');
    var val = yes ? (input ? input.value.trim() : true) : null;
    S.askResolve = null;
    closeSheet();
    if (r) r(val);
  }
  var toastTimer;
  function toast(msg, kind) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.className = 'show ' + (kind || '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = ''; }, 3200);
  }
  function busy(btn, on) {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.innerHTML; btn.innerHTML = 'Saving…'; btn.disabled = true; }
    if (on) { var box = btn.closest('section, .sheet') || document; box.querySelectorAll('[id]').forEach(function (el) { delete S.drafts[el.id]; }); saveDrafts(); }
    else { btn.innerHTML = btn.dataset.label || btn.innerHTML; btn.disabled = false; }
  }
  function confetti() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var cv = document.getElementById('confetti'), ctx = cv.getContext('2d');
    var W = cv.width = innerWidth * devicePixelRatio, H = cv.height = innerHeight * devicePixelRatio;
    var cols = ['#F76707', '#FFA94D', '#2F9E44', '#1C7ED6', '#FCC419', '#E64980'];
    var parts = [];
    for (var i = 0; i < 140; i++) {
      parts.push({ x: W / 2 + (Math.random() - 0.5) * W * 0.3, y: H * 0.35, vx: (Math.random() - 0.5) * 22 * devicePixelRatio, vy: (-Math.random() * 18 - 6) * devicePixelRatio, s: (5 + Math.random() * 6) * devicePixelRatio, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: cols[i % cols.length] });
    }
    var start = performance.now();
    cv.style.display = 'block';
    (function frame(now) {
      ctx.clearRect(0, 0, W, H);
      parts.forEach(function (p) {
        p.x += p.vx; p.y += p.vy; p.vy += 0.7 * devicePixelRatio; p.vx *= 0.985; p.r += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); ctx.restore();
      });
      if (now - start < 1800) requestAnimationFrame(frame); else { ctx.clearRect(0, 0, W, H); cv.style.display = 'none'; }
    })(start);
  }

  // ------------------------------------------------------------ events
  var ACTIONS = {
    tab: function (el) { S.tab = el.getAttribute('data-tab'); S.overlay = null; render(); window.scrollTo(0, 0); },
    day: function (el) { S.day = el.getAttribute('data-d'); render(); },
    quick: function (el) { quickTick(el.getAttribute('data-h')); },
    openCheck: function (el) { openCheck(el.getAttribute('data-h')); },
    pickStatus: function (el) { pickStatus(el.getAttribute('data-s')); },
    saveCheckSheet: saveCheckSheet,
    newHabit: function () { openHabitEditor(null); },
    editHabit: function (el) { openHabitEditor(el.getAttribute('data-h')); },
    saveHabit: function (el) { saveHabit(el); },
    archiveHabit: function (el) { archiveHabit(el.getAttribute('data-h')); },
    restoreHabit: function (el) { archiveHabit(el.getAttribute('data-h'), false); },
    pickEmoji: function (el) { document.getElementById('hb-emoji').value = el.getAttribute('data-e'); },
    schedMode: function (el) {
      var v = el.getAttribute('data-v'), root = document.getElementById('sheet');
      root.querySelectorAll('#hb-sched button').forEach(function (b) { b.classList.toggle('on', b === el); });
      root.querySelector('.sched-days').classList.toggle('hidden', v !== 'weekdays');
      root.querySelector('.sched-times').classList.toggle('hidden', v !== 'perWeek' && v !== 'perMonth');
    },
    toggleDay: function (el) { el.classList.toggle('on'); },
    numToggle: function (el) { document.querySelector('.num-fields').classList.toggle('hidden', !el.checked); },
    shareMode: function (el) {
      var box = el.closest('.share');
      box.setAttribute('data-mode', el.getAttribute('data-v'));
      box.querySelectorAll('.seg button').forEach(function (b) { b.classList.toggle('on', b === el); });
      box.querySelector('.share-people').classList.toggle('hidden', el.getAttribute('data-v') !== 'some');
    },
    closeSheet: closeSheet,
    nextGoal: function () { S.goalPick++; render(); },
    groupPeriod: function (el) { S.groupPeriod = el.getAttribute('data-v'); render(); },
    openPerson: function (el) { S.overlay = { type: 'person', id: el.getAttribute('data-id') }; render(); window.scrollTo(0, 0); },
    closeOverlay: function () { S.overlay = null; render(); window.scrollTo(0, 0); },
    personReport: function (el) { S.overlay = null; S.tab = 'insights'; S.insights = 'report'; S.reportUser = el.getAttribute('data-id'); S.reportMonth = null; render(); window.scrollTo(0, 0); },
    goalsYear: function (el) { S.goalsYear = +el.getAttribute('data-v'); render(); },
    newGoal: function (el) { openGoalEditor(null, +el.getAttribute('data-y'), el.getAttribute('data-c')); },
    pickCat: function (el) { document.querySelectorAll('#gl-cat button').forEach(function (b) { b.classList.toggle('on', b === el); }); },
    goalsNext: function () { S.tab = 'goals'; S.goalsYear = +today().slice(0, 4) + 1; render(); window.scrollTo(0, 0); },
    openCheer: function (el) { openCheer(el.getAttribute('data-h'), el.getAttribute('data-d')); },
    pickCheer: function (el) { S.cheer.emoji = el.getAttribute('data-e'); document.querySelectorAll('.cheer-picks button').forEach(function (b) { b.classList.toggle('on', b === el); }); },
    saveCheer: function () { saveCheer(false); },
    removeCheer: function () { saveCheer(true); },
    editGoal: function (el) { openGoalEditor(el.getAttribute('data-id')); },
    saveGoal: function (el) { saveGoal(el); },
    archiveGoal: function (el) {
      var id = el.getAttribute('data-id');
      ask('Remove this goal?', { ok: 'Remove', danger: true }).then(function (yes) {
        if (yes) api('archiveGoal', { id: id }).then(function () { return refresh(true); }).catch(function (e) { toast(e.message, 'bad'); });
      });
    },
    addProgress: function (el) { openProgress(el.getAttribute('data-id')); },
    saveProgress: function (el) { saveProgress(el); },
    goalStatus: function (el) { setGoalStatus(el.getAttribute('data-id'), el.getAttribute('data-m'), el.getAttribute('data-v')); },
    newRock: function (el) { openRockEditor(null, el.getAttribute('data-m')); },
    editRock: function (el) { openRockEditor(el.getAttribute('data-id')); },
    saveRock: function (el) { saveRock(el); },
    deleteRock: function (el) {
      var id = el.getAttribute('data-id');
      ask('Delete this rock?', { ok: 'Delete', danger: true }).then(function (yes) {
        if (yes) api('deleteRock', { id: id }).then(function () { return refresh(true); }).catch(function (e) { toast(e.message, 'bad'); });
      });
    },
    rockResult: function (el) { setRockResult(el.getAttribute('data-id'), el.getAttribute('data-v')); },
    moneyWeek: function (el) { S.moneyWeek = el.getAttribute('data-w'); render(); },
    bankOpen: function () { S.bankOpen = true; try { sessionStorage.setItem(P + 'bankOpen', '1'); } catch (e) { /* ignore */ } render(); },
    bankClose: function () { S.bankOpen = false; delete S.drafts['bk-app']; delete S.drafts['bk-user']; saveDrafts(); try { sessionStorage.removeItem(P + 'bankOpen'); } catch (e) { /* ignore */ } render(); },
    bankConnect: function (el) {
      bankCall(el, 'bankConnect', { appToken: document.getElementById('bk-app').value.trim(), userToken: document.getElementById('bk-user').value.trim() }, 'Bank connected. Check which accounts to use.');
    },
    bankSave: function (el) {
      var pick = function (g) { return Array.prototype.map.call(document.querySelectorAll('input[data-bank="' + g + '"]:checked'), function (i) { return i.value; }); };
      bankCall(el, 'bankSave', { savingsAccounts: pick('sav'), spendingAccounts: pick('spend') }, 'Saved and synced');
    },
    bankSync: function (el) { bankCall(el, 'bankSync', {}, 'Synced with your bank'); },
    bankUnlink: function () {
      ask('Unlink your bank?', { detail: 'Your past weekly figures stay. Nudge deletes your Akahu codes. You can also revoke access at my.akahu.nz.', ok: 'Unlink', danger: true }).then(function (yes) {
        if (yes) api('bankUnlink').then(function () { D().bank = null; saveData(); render(); toast('Bank unlinked'); }).catch(function (e) { toast(e.message, 'bad'); });
      });
    },
    saveMoney: function (el) { saveMoney(el); },
    saveMoneySettings: function (el) { saveMoneySettings(el); },
    insights: function (el) { S.insights = el.getAttribute('data-v'); render(); },
    saveNote: function (el) {
      var u = el.getAttribute('data-u'), m = el.getAttribute('data-m'), text = document.getElementById('mn-note').value.trim();
      busy(el, true);
      api('saveMentorNote', { menteeId: u, month: m, note: text }).then(function () {
        var list = D().mentorNotes = D().mentorNotes || [];
        var n = list.filter(function (x) { return x.menteeId === u && x.month === m; })[0];
        if (n) n.note = text; else list.push({ id: u + '|' + m, menteeId: u, mentorId: me().id, month: m, note: text });
        saveData(); render(); toast('Note saved', 'good');
      }).catch(function (e) { busy(el, false); toast(e.message, 'bad'); });
    },
    print: function () { try { window.print(); } catch (e) { toast('Printing is not available here', 'bad'); } },
    askYes: function () { answerAsk(true); },
    askNo: function () { answerAsk(false); },
    openSettings: function () { S.overlay = { type: 'settings' }; render(); window.scrollTo(0, 0); },
    saveProfile: function (el) { saveProfile(el); },
    adminAdd: function (el) {
      busy(el, true);
      var g = document.getElementById('ad-group'), r = document.getElementById('ad-role');
      api('addUser', { name: document.getElementById('ad-name').value, email: document.getElementById('ad-email').value, pin: document.getElementById('ad-pin').value, groupId: g ? g.value : '', role: r ? r.value : 'mentee' })
        .then(function () { toast('Person added', 'good'); refresh(true); render(); })
        .catch(function (e) { busy(el, false); toast(e.message, 'bad'); });
    },
    adminPin: function (el) {
      var id = el.getAttribute('data-id');
      ask('Reset PIN for ' + el.getAttribute('data-name'), { input: 'New 4-digit PIN', ok: 'Reset PIN' }).then(function (pin) {
        if (pin) resetPin(id, pin);
      });
    },
    addGroup: function (el) {
      busy(el, true);
      api('addGroup', { name: document.getElementById('ad-gname').value }).then(function () { toast('Group added', 'good'); render(); })
        .catch(function (e) { busy(el, false); toast(e.message, 'bad'); });
    },
    renameGroup: function (el) {
      var id = el.getAttribute('data-id');
      ask('Rename ' + el.getAttribute('data-name'), { input: 'New name', text: true, value: el.getAttribute('data-name'), ok: 'Rename' }).then(function (name) {
        if (name) api('renameGroup', { id: id, name: name }).then(function () { toast('Renamed', 'good'); refresh(true); render(); }).catch(function (e) { toast(e.message, 'bad'); });
      });
    },
    adminActive: function (el) {
      var id = el.getAttribute('data-id'), on = el.getAttribute('data-v') === '1';
      var go = on ? Promise.resolve(true) : ask('Remove this person?', { detail: 'Their data stays in the sheet and you can restore them later.', ok: 'Remove', danger: true });
      go.then(function (yes) {
        if (yes) api('setActive', { userId: id, active: on }).then(function () { refresh(true).then(function () { if (S.overlay) render(); }); }).catch(function (e) { toast(e.message, 'bad'); });
      });
    },
    signOut: function () {
      var detail = Outbox.q.length ? 'Some ticks have not synced yet and will be lost.' : '';
      ask('Sign out of Nudge on this device?', { detail: detail, ok: 'Sign out', danger: !!detail }).then(function (yes) {
        if (!yes) return;
        api('logout').catch(function () { /* already gone */ });
        Outbox.q = []; Outbox.save();
        signOutLocal();
      });
    },
    resetDemo: function () { ask('Reset all demo data?', { ok: 'Reset', danger: true }).then(function (yes) { if (yes) Demo.reset(); }); },
    refresh: function () { setSync('saving'); Outbox.flush(); refresh().then(function () { if (!Outbox.q.length) setSync('ok'); }); },
    retryLogin: function () { Login.users = null; renderLogin(); },
    pickUser: function (el) { Login.pick = el.getAttribute('data-id'); Login.pin = ''; Login.error = ''; renderLogin(); },
    pinKey: function (el) { pinKey(el.getAttribute('data-k')); },
    pinDel: function () { Login.pin = Login.pin.slice(0, -1); renderLogin(); },
    pinBack: function () { Login.pick = null; Login.pin = ''; Login.error = ''; renderLogin(); }
  };
  function resetPin(id, pin) {
    api('resetPin', { userId: id, pin: pin }).then(function () { toast('PIN reset. They will need to sign in again.', 'good'); })
      .catch(function (e) { toast(e.message, 'bad'); });
  }

  document.addEventListener('click', function (ev) {
    var el = ev.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');
    if (el.tagName === 'INPUT' && el.type === 'checkbox') { ACTIONS[act] && ACTIONS[act](el); return; }
    if (ACTIONS[act]) { ev.preventDefault(); ACTIONS[act](el); }
  });
  document.addEventListener('input', function (ev) {
    var t = ev.target;
    if (t.getAttribute && t.getAttribute('data-input') === 'ckValue') onValueInput();
    if (t.id && t.closest && t.closest('#main') && t.type !== 'checkbox' && t.type !== 'password') { S.drafts[t.id] = t.value; saveDrafts(); }
  });
  document.addEventListener('change', function (ev) {
    var k = ev.target.getAttribute && ev.target.getAttribute('data-change');
    if (k === 'reportUser') { S.reportUser = ev.target.value; render(); }
    if (k === 'reportMonth') { S.reportMonth = ev.target.value; render(); }
  });
  document.addEventListener('keydown', function (ev) {
    if (!S.token && Login.pick && /^\d$/.test(ev.key)) pinKey(ev.key);
    if (!S.token && Login.pick && ev.key === 'Backspace') ACTIONS.pinDel();
    if (ev.key === 'Escape') closeSheet();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && S.token && S.data) { refresh(true); Outbox.flush(); }
  });

  // ------------------------------------------------------------ start
  function boot() {
    var st = document.createElement('style');
    st.textContent = C.REPORT_CSS;
    document.head.appendChild(st);
    if (DEMO) Demo.init();
    if ('serviceWorker' in navigator && location.protocol === 'https:' && !DEMO_PREVIEW()) {
      navigator.serviceWorker.register('sw.js').catch(function () { /* not supported here */ });
    }
    if (S.token && S.data) { render(); refresh(true); Outbox.flush(); }
    else if (S.token) { renderLoading(); refresh(); }
    else renderLogin();
  }
  function DEMO_PREVIEW() { return window.self !== window.top; }
  boot();
})();
