/*
 * Nudge core logic.
 * This one file is shared by the phone app (for stats, reports and demo mode)
 * and by Apps Script (copy it in as Core.gs). Keep both copies identical.
 */
var NudgeCore = (function () {
  'use strict';

  // Sheet tabs and their columns. The first column is always the row id.
  var TABLES = {
    Groups: ['id', 'name', 'createdAt'],
    Users: ['id', 'name', 'groupId', 'role', 'email', 'pinHash', 'isAdmin', 'active', 'reminderHour', 'lastNudge', 'failedAttempts', 'lockUntil', 'weeklyLimit', 'savingsGoal', 'savingsGoalDate', 'financeShare', 'createdAt'],
    Sessions: ['id', 'userId', 'createdAt'],
    Habits: ['id', 'userId', 'name', 'emoji', 'schedule', 'days', 'timesPer', 'target', 'unit', 'goalId', 'shareWith', 'archived', 'archivedAt', 'createdAt', 'sort'],
    Checks: ['id', 'habitId', 'userId', 'date', 'status', 'value', 'comment', 'updatedAt'],
    Finance: ['id', 'userId', 'weekStart', 'savings', 'spending', 'source', 'updatedAt'],
    BankLinks: ['id', 'accounts', 'savingsAccounts', 'spendingAccounts', 'lastSync', 'status', 'error'],
    Goals: ['id', 'userId', 'year', 'category', 'title', 'why', 'target', 'unit', 'manualProgress', 'shareWith', 'archived', 'createdAt'],
    GoalStatus: ['id', 'goalId', 'userId', 'month', 'status', 'note', 'updatedAt'],
    Rocks: ['id', 'userId', 'month', 'title', 'goalId', 'result', 'note', 'shareWith', 'createdAt'],
    Encouragements: ['id', 'habitId', 'date', 'toUserId', 'fromUserId', 'emoji', 'text', 'createdAt'],
    MentorNotes: ['id', 'menteeId', 'mentorId', 'month', 'note', 'updatedAt'],
    Reports: ['id', 'userId', 'month', 'kind', 'sentAt'],
    Settings: ['key', 'value']
  };
  var DEFAULT_SETTINGS = {
    timezone: 'Pacific/Auckland',
    appUrl: '',
    currency: 'NZD',
    headsUpDay: '1',
    reportDay: '3',
    jobHour: '7'
  };
  var WRITE_ACTIONS = ['login', 'logout', 'saveCheck', 'saveHabit', 'archiveHabit', 'saveFinance', 'saveFinanceSettings',
    'saveGoal', 'archiveGoal', 'saveGoalStatus', 'saveRock', 'deleteRock', 'saveProfile',
    'addUser', 'resetPin', 'setActive', 'addGroup', 'renameGroup', 'encourage', 'deleteEncouragement', 'saveMentorNote',
    'bankConnect', 'bankSave', 'bankSync', 'bankUnlink'];
  var CATEGORIES = [
    { id: 'health', name: 'Health', emoji: '💪' },
    { id: 'moral', name: 'Moral', emoji: '🧭' },
    { id: 'family', name: 'Family', emoji: '👨‍👩‍👧' },
    { id: 'financial', name: 'Financial', emoji: '💰' },
    { id: 'care', name: 'Care & Giving', emoji: '🤝' }
  ];
  var CATEGORY_IDS = CATEGORIES.map(function (c) { return c.id; });
  function categoryOf(id) { return CATEGORIES.filter(function (c) { return c.id === id; })[0] || { id: '', name: 'Other', emoji: '🎯' }; }

  // ---------------------------------------------------------------- helpers
  function NudgeError(message, code) {
    this.name = 'NudgeError';
    this.message = message;
    this.userMessage = message;
    this.code = code || 'invalid';
  }
  NudgeError.prototype = Object.create(Error.prototype);
  function fail(message, code) { throw new NudgeError(message, code); }

  function num(v, dflt) {
    var d = dflt === undefined ? null : dflt;
    if (v === '' || v === null || v === undefined) return d;
    var n = Number(v);
    return isNaN(n) ? d : n;
  }
  function bool(v) { return v === true || v === 'true' || v === 'TRUE'; }
  function str(v, max) {
    v = v === null || v === undefined ? '' : String(v).trim();
    return max ? v.slice(0, max) : v;
  }
  function parseJSON(v, dflt) {
    if (!v) return dflt;
    try { return JSON.parse(v); } catch (e) { return dflt; }
  }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function round1(x) { return Math.round(x * 1000) / 1000; }
  function pctText(p) { return p === null || p === undefined ? '–' : Math.round(p * 100) + '%'; }
  function thousands(n) {
    var neg = n < 0, s = String(Math.round(Math.abs(n)));
    s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + s;
  }
  function money(n) {
    if (n === null || n === undefined || isNaN(n)) return '–';
    return (n < 0 ? '-$' : '$') + thousands(Math.abs(n));
  }
  function ordinal(n) { var s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  // ---------------------------------------------------------------- dates (all 'yyyy-mm-dd' strings)
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  function parseD(s) { var p = s.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +(p[2] || 1))); }
  function fmtD(d) { return d.toISOString().slice(0, 10); }
  function addDays(s, n) { var d = parseD(s); d.setUTCDate(d.getUTCDate() + n); return fmtD(d); }
  function dow(s) { return parseD(s).getUTCDay(); }
  function mondayOf(s) { return addDays(s, -((dow(s) + 6) % 7)); }
  function monthOf(s) { return s.slice(0, 7); }
  function monthStart(m) { return m + '-01'; }
  function monthEnd(m) { var d = parseD(m + '-01'); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return fmtD(d); }
  function addMonths(m, n) { var d = parseD(m + '-01'); d.setUTCMonth(d.getUTCMonth() + n); return fmtD(d).slice(0, 7); }
  function daysBetween(a, b) { return Math.round((parseD(b) - parseD(a)) / 86400000); }
  function maxD(a, b) { return a > b ? a : b; }
  function minD(a, b) { return a < b ? a : b; }
  function monthLabel(m) { return MONTHS[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4); }
  function monthName(m) { return MONTHS[+m.slice(5, 7) - 1]; }
  function shortDate(s) { var d = parseD(s); return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()].slice(0, 3); }
  function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || ''); }
  function isMonth(s) { return /^\d{4}-\d{2}$/.test(s || ''); }

  // ---------------------------------------------------------------- normalisers (sheet strings -> typed objects)
  var norm = {
    Users: function (r) {
      return {
        id: str(r.id), name: str(r.name), groupId: str(r.groupId), role: str(r.role) === 'mentor' ? 'mentor' : 'mentee',
        email: str(r.email), pinHash: str(r.pinHash),
        isAdmin: bool(r.isAdmin), active: !(r.active === false || r.active === 'false' || r.active === 'FALSE'),
        reminderHour: num(r.reminderHour), lastNudge: str(r.lastNudge),
        failedAttempts: num(r.failedAttempts, 0), lockUntil: str(r.lockUntil),
        weeklyLimit: num(r.weeklyLimit), savingsGoal: num(r.savingsGoal), savingsGoalDate: str(r.savingsGoalDate),
        financeShare: parseJSON(r.financeShare, {}) || {}, createdAt: str(r.createdAt)
      };
    },
    Habits: function (r) {
      return {
        id: str(r.id), userId: str(r.userId), name: str(r.name), emoji: str(r.emoji) || '✅',
        schedule: str(r.schedule) || 'daily',
        days: str(r.days) ? str(r.days).split(',').map(Number) : [],
        timesPer: num(r.timesPer, 1), target: num(r.target), unit: str(r.unit), goalId: str(r.goalId),
        shareWith: str(r.shareWith), archived: bool(r.archived), archivedAt: str(r.archivedAt),
        createdAt: str(r.createdAt), sort: num(r.sort, 0)
      };
    },
    Checks: function (r) {
      return { id: str(r.id), habitId: str(r.habitId), userId: str(r.userId), date: str(r.date), status: str(r.status), value: num(r.value), comment: str(r.comment) };
    },
    Finance: function (r) {
      return { id: str(r.id), userId: str(r.userId), weekStart: str(r.weekStart), savings: num(r.savings), spending: num(r.spending), source: str(r.source) || 'manual' };
    },
    Goals: function (r) {
      return {
        id: str(r.id), userId: str(r.userId), year: num(r.year), category: str(r.category), title: str(r.title), why: str(r.why),
        target: num(r.target), unit: str(r.unit), manualProgress: num(r.manualProgress, 0),
        shareWith: str(r.shareWith), archived: bool(r.archived), createdAt: str(r.createdAt)
      };
    },
    GoalStatus: function (r) {
      return { id: str(r.id), goalId: str(r.goalId), userId: str(r.userId), month: str(r.month), status: str(r.status), note: str(r.note) };
    },
    Rocks: function (r) {
      return { id: str(r.id), userId: str(r.userId), month: str(r.month), title: str(r.title), goalId: str(r.goalId), result: str(r.result), note: str(r.note), shareWith: str(r.shareWith) };
    },
    Encouragements: function (r) {
      return { id: str(r.id), habitId: str(r.habitId), date: str(r.date), toUserId: str(r.toUserId), fromUserId: str(r.fromUserId), emoji: str(r.emoji), text: str(r.text), createdAt: str(r.createdAt) };
    },
    MentorNotes: function (r) {
      return { id: str(r.id), menteeId: str(r.menteeId), mentorId: str(r.mentorId), month: str(r.month), note: str(r.note) };
    },
    BankLinks: function (r) {
      return {
        id: str(r.id), accounts: parseJSON(r.accounts, []) || [], savingsAccounts: str(r.savingsAccounts) ? str(r.savingsAccounts).split(',') : [],
        spendingAccounts: str(r.spendingAccounts) ? str(r.spendingAccounts).split(',') : [], lastSync: str(r.lastSync), status: str(r.status), error: str(r.error)
      };
    }
  };

  // viewer: { id, role, groupId }, groupOf: map of userId -> groupId.
  function canSee(item, viewer, groupOf) {
    if (item.userId === viewer.id) return true;
    if (!groupOf || groupOf[item.userId] !== viewer.groupId) return false;
    if (viewer.role === 'mentor') return true;
    if (item.shareWith === 'all') return true;
    return item.shareWith ? item.shareWith.split(',').indexOf(viewer.id) >= 0 : false;
  }

  // ---------------------------------------------------------------- habit maths
  function isFlexible(h) { return h.schedule === 'perWeek' || h.schedule === 'perMonth'; }
  function isDue(h, date) {
    if (h.schedule === 'daily') return true;
    if (h.schedule === 'weekdays') return h.days.indexOf(dow(date)) >= 0;
    return false;
  }
  function bucketStart(h, d) { return h.schedule === 'perWeek' ? mondayOf(d) : monthStart(monthOf(d)); }
  function bucketEnd(h, b) { return h.schedule === 'perWeek' ? addDays(b, 6) : monthEnd(monthOf(b)); }
  function statusOf(c) { return c ? c.status : ''; }

  function indexChecks(checks) {
    var idx = {};
    for (var i = 0; i < checks.length; i++) {
      var c = checks[i];
      (idx[c.habitId] = idx[c.habitId] || {})[c.date] = c;
    }
    return idx;
  }
  function bucketCounts(byDate, b, be, upTo) {
    var r = { done: 0, fail: 0, skip: 0 };
    var stop = upTo ? minD(be, upTo) : be;
    for (var d = b; d <= stop; d = addDays(d, 1)) {
      var st = statusOf(byDate[d]);
      if (st === 'done') r.done++; else if (st === 'fail') r.fail++; else if (st === 'skip') r.skip++;
    }
    return r;
  }

  /*
   * Completion for one habit between start and end (inclusive).
   * Daily and set-day habits: each due day counts; skips are left out; today only counts once filled in.
   * X per week / month: each week or month needs X ticks (minus skips). A week or month that is still
   * running is never counted against you. Partial weeks or months are weighted by the days that overlap.
   */
  function habitStats(h, byDate, start, end, today) {
    var r = { expected: 0, achieved: 0, done: 0, fail: 0, skip: 0, blank: 0 };
    byDate = byDate || {};
    var s = maxD(start, h.createdAt || start);
    var hardEnd = h.archived && h.archivedAt ? minD(end, h.archivedAt) : end;
    var e = minD(hardEnd, today);
    if (s > e) return r;
    var flex = isFlexible(h), d, st;
    for (d = s; d <= e; d = addDays(d, 1)) {
      st = statusOf(byDate[d]);
      if (flex) {
        if (st === 'done') r.done++; else if (st === 'fail') r.fail++; else if (st === 'skip') r.skip++;
        continue;
      }
      if (!isDue(h, d)) continue;
      if (st === 'skip') { r.skip++; continue; }
      if (d === today && !st) continue;
      r.expected++;
      if (st === 'done') { r.done++; r.achieved++; } else if (st === 'fail') r.fail++; else r.blank++;
    }
    if (flex) {
      var b = bucketStart(h, s);
      while (b <= hardEnd && b <= today) {
        var be = bucketEnd(h, b);
        var ovS = maxD(b, s), ovE = minD(be, hardEnd);
        if (ovS <= ovE) {
          var c = bucketCounts(byDate, b, be);
          var tgt = Math.max(0, h.timesPer - c.skip);
          if (be >= today) tgt = Math.min(tgt, c.done);
          var f = (daysBetween(ovS, ovE) + 1) / (daysBetween(b, be) + 1);
          r.expected += f * tgt;
          r.achieved += f * Math.min(c.done, tgt);
        }
        b = addDays(be, 1);
      }
    }
    return r;
  }
  function ratio(r) { return r.expected > 0 ? Math.min(1, r.achieved / r.expected) : null; }
  function combine(list) {
    var t = { expected: 0, achieved: 0, done: 0, fail: 0, skip: 0, blank: 0 };
    list.forEach(function (r) { for (var k in t) t[k] += r[k]; });
    return t;
  }

  // Progress inside the current week or month for a flexible habit.
  function bucketProgress(h, byDate, date) {
    var b = bucketStart(h, date), be = bucketEnd(h, b);
    var c = bucketCounts(byDate || {}, b, be);
    return { done: c.done, target: Math.max(0, h.timesPer - c.skip), skip: c.skip, label: h.schedule === 'perWeek' ? 'this week' : 'this month' };
  }

  function currentStreak(h, byDate, today) {
    byDate = byDate || {};
    var n = 0, start = h.createdAt || addDays(today, -730), i, d, st;
    if (!isFlexible(h)) {
      for (d = today, i = 0; d >= start && i < 1500; d = addDays(d, -1), i++) {
        if (!isDue(h, d)) continue;
        st = statusOf(byDate[d]);
        if (st === 'skip' || (d === today && !st)) continue;
        if (st === 'done') n++; else break;
      }
      return { n: n, unit: n === 1 ? 'day' : 'days' };
    }
    var b = bucketStart(h, today), first = true;
    for (i = 0; i < 200 && bucketEnd(h, b) >= start; i++) {
      var c = bucketCounts(byDate, b, bucketEnd(h, b));
      var tgt = Math.max(0, h.timesPer - c.skip);
      if (tgt > 0 && c.done >= tgt) n++;
      else if (!first && tgt > 0) break;
      first = false;
      b = bucketStart(h, addDays(b, -1));
    }
    var wk = h.schedule === 'perWeek';
    return { n: n, unit: wk ? (n === 1 ? 'week' : 'weeks') : (n === 1 ? 'month' : 'months') };
  }

  function longestStreak(h, byDate, start, end, today) {
    if (isFlexible(h)) return null;
    byDate = byDate || {};
    var best = 0, run = 0, s = maxD(start, h.createdAt || start), e = minD(end, today);
    for (var d = s; d <= e; d = addDays(d, 1)) {
      if (!isDue(h, d)) continue;
      var st = statusOf(byDate[d]);
      if (st === 'skip' || (d === today && !st)) continue;
      if (st === 'done') { run++; if (run > best) best = run; } else run = 0;
    }
    return best;
  }

  function scheduleText(h) {
    var unit = h.target ? ' (' + thousands(h.target) + (h.unit ? ' ' + h.unit : '') + ')' : '';
    if (h.schedule === 'daily') return 'Every day' + unit;
    if (h.schedule === 'weekdays') {
      var order = [1, 2, 3, 4, 5, 6, 0];
      return order.filter(function (x) { return h.days.indexOf(x) >= 0; }).map(function (x) { return DAYS[x].slice(0, 3); }).join(', ') + unit;
    }
    if (h.schedule === 'perWeek') return h.timesPer + ' times a week' + unit;
    return h.timesPer + ' times a month' + unit;
  }

  // ---------------------------------------------------------------- group stats
  function leaderboard(data, start, end, today) {
    var idx = indexChecks(data.checks);
    return data.users.filter(function (u) { return u.role !== 'mentor'; }).map(function (u) {
      var hs = data.habits.filter(function (h) {
        return h.userId === u.id && h.shareWith === 'all' && !(h.archived && h.archivedAt && h.archivedAt < start);
      });
      var t = combine(hs.map(function (h) { return habitStats(h, idx[h.id], start, end, today); }));
      var p = ratio(t);
      return { userId: u.id, name: u.name, pct: p === null ? null : round1(p), habits: hs.length };
    }).sort(function (a, b) {
      return (b.pct === null ? -1 : b.pct) - (a.pct === null ? -1 : a.pct);
    });
  }

  function awards(data, month, today) {
    var lb = leaderboard(data, monthStart(month), monthEnd(month), today).filter(function (x) { return x.pct !== null; });
    var pm = addMonths(month, -1);
    var prev = leaderboard(data, monthStart(pm), monthEnd(pm), today);
    var res = {};
    function names(list) { return list.map(function (x) { return x.name; }); }
    if (lb.length) {
      var top = lb[0].pct;
      res.mvp = { names: names(lb.filter(function (x) { return x.pct === top; })), detail: pctText(top) + ' of shared habits done' };
    }
    if (lb.length >= 2) {
      var low = lb[lb.length - 1].pct;
      if (low < lb[0].pct) res.woodenSpoon = { names: names(lb.filter(function (x) { return x.pct === low; })), detail: pctText(low) + '. Next month is a fresh start!' };
    }
    var deltas = [];
    lb.forEach(function (x) {
      var p = prev.filter(function (y) { return y.userId === x.userId; })[0];
      if (p && p.pct !== null) deltas.push({ name: x.name, d: round1(x.pct - p.pct) });
    });
    deltas.sort(function (a, b) { return b.d - a.d; });
    if (deltas.length && deltas[0].d >= 0.01) {
      var bd = deltas[0].d;
      res.mostImproved = { names: names(deltas.filter(function (x) { return x.d === bd; })), detail: 'Up ' + plural(Math.round(bd * 100), 'point', 'points') + ' on ' + monthName(pm) };
    }
    var scores = {};
    data.rocks.forEach(function (r) {
      if (r.month !== month || r.shareWith !== 'all') return;
      var s = r.result === 'done' ? 1 : r.result === 'partly' ? 0.5 : 0;
      scores[r.userId] = (scores[r.userId] || 0) + s;
    });
    var best = 0;
    Object.keys(scores).forEach(function (k) { if (scores[k] > best) best = scores[k]; });
    if (best > 0) {
      var who = data.users.filter(function (u) { return scores[u.id] === best; });
      res.rockStar = { names: names(who), detail: best + ' rock' + (best === 1 ? '' : 's') + ' smashed' };
    }
    return res;
  }

  // ---------------------------------------------------------------- goals
  function goalProgress(g, habits, checks, today) {
    var linked = habits.filter(function (h) { return h.goalId === g.id; });
    var byId = {};
    linked.forEach(function (h) { byId[h.id] = h; });
    var y = String(g.year), sum = 0;
    checks.forEach(function (c) {
      var h = byId[c.habitId];
      if (!h || c.status !== 'done' || c.date.slice(0, 4) !== y) return;
      sum += h.target && c.value !== null ? c.value : 1;
    });
    var ty = +today.slice(0, 4), pace;
    if (g.year < ty) pace = 1; else if (g.year > ty) pace = 0;
    else pace = (daysBetween(ty + '-01-01', today) + 1) / (daysBetween(ty + '-01-01', ty + '-12-31') + 1);
    return { progress: Math.round((g.manualProgress + sum) * 100) / 100, fromHabits: sum, linkedHabitIds: linked.map(function (h) { return h.id; }), pace: round1(pace) };
  }

  // ---------------------------------------------------------------- finance
  function financeView(entries, owner, mode) {
    entries = entries.slice().sort(function (a, b) { return a.weekStart < b.weekStart ? -1 : 1; });
    if (mode === 'exact') {
      return {
        mode: 'exact', weeklyLimit: owner.weeklyLimit, savingsGoal: owner.savingsGoal, savingsGoalDate: owner.savingsGoalDate,
        entries: entries.map(function (e) { return { weekStart: e.weekStart, savings: e.savings, spending: e.spending, source: e.source }; })
      };
    }
    var prev = null, out = [];
    entries.forEach(function (e) {
      out.push({
        weekStart: e.weekStart,
        savingsChangePct: prev && prev.savings && e.savings !== null ? round1((e.savings - prev.savings) / Math.abs(prev.savings) * 100) : null,
        spendPct: owner.weeklyLimit && e.spending !== null ? Math.round(e.spending / owner.weeklyLimit * 100) : null
      });
      if (e.savings !== null) prev = e;
    });
    var last = entries.filter(function (e) { return e.savings !== null; }).pop();
    return {
      mode: 'trend', hasLimit: !!owner.weeklyLimit, savingsGoalDate: owner.savingsGoalDate,
      goalPct: owner.savingsGoal && last ? Math.round(last.savings / owner.savingsGoal * 100) : null,
      entries: out
    };
  }

  function financeSummary(view, start, end) {
    if (!view) return null;
    var inRange = view.entries.filter(function (e) { return e.weekStart >= start && e.weekStart <= end; });
    var s = { mode: view.mode, weeks: inRange.length };
    if (view.mode === 'exact') {
      var withSav = view.entries.filter(function (e) { return e.savings !== null; });
      var before = withSav.filter(function (e) { return e.weekStart < start; }).pop();
      var lastIn = withSav.filter(function (e) { return e.weekStart >= start && e.weekStart <= end; }).pop();
      var firstIn = withSav.filter(function (e) { return e.weekStart >= start && e.weekStart <= end; })[0];
      var base = before || firstIn;
      s.startSavings = base ? base.savings : null;
      s.endSavings = lastIn ? lastIn.savings : null;
      s.change = s.startSavings !== null && s.endSavings !== null ? s.endSavings - s.startSavings : null;
      var spent = inRange.filter(function (e) { return e.spending !== null; });
      s.totalSpending = spent.reduce(function (a, e) { return a + e.spending; }, 0);
      s.avgSpending = spent.length ? s.totalSpending / spent.length : null;
      s.weeklyLimit = view.weeklyLimit;
      s.weeksOver = view.weeklyLimit ? spent.filter(function (e) { return e.spending > view.weeklyLimit; }).length : null;
      s.savingsGoal = view.savingsGoal;
      s.goalPct = view.savingsGoal && s.endSavings !== null ? Math.round(s.endSavings / view.savingsGoal * 100) : null;
    } else {
      var ch = inRange.filter(function (e) { return e.savingsChangePct !== null; });
      s.savingsChangePct = ch.length ? round1(ch.reduce(function (a, e) { return a + e.savingsChangePct; }, 0)) : null;
      var sp = inRange.filter(function (e) { return e.spendPct !== null; });
      s.avgSpendPct = sp.length ? Math.round(sp.reduce(function (a, e) { return a + e.spendPct; }, 0) / sp.length) : null;
      s.weeksOver = view.hasLimit ? sp.filter(function (e) { return e.spendPct > 100; }).length : null;
      s.goalPct = view.goalPct;
    }
    return s;
  }

  // ---------------------------------------------------------------- monthly report
  function buildReport(data, userId, month, today) {
    var user = data.users.filter(function (u) { return u.id === userId; })[0] || { id: userId, name: 'Unknown' };
    var start = monthStart(month), end = monthEnd(month);
    var pm = addMonths(month, -1), ps = monthStart(pm), pe = monthEnd(pm);
    var idx = indexChecks(data.checks);
    var habits = data.habits.filter(function (h) {
      return h.userId === userId && h.createdAt <= end && !(h.archived && h.archivedAt && h.archivedAt < start);
    });
    var rows = habits.map(function (h) {
      var r = habitStats(h, idx[h.id], start, end, today);
      var p = habitStats(h, idx[h.id], ps, pe, today);
      return {
        id: h.id, name: h.name, emoji: h.emoji, schedule: scheduleText(h), stats: r,
        pct: ratio(r), prevPct: h.createdAt <= pe ? ratio(p) : null,
        streak: longestStreak(h, idx[h.id], start, end, today), shared: h.shareWith === 'all'
      };
    });
    var overall = ratio(combine(rows.map(function (x) { return x.stats; })));
    var prevOverall = ratio(combine(habits.filter(function (h) { return h.createdAt <= pe; }).map(function (h) { return habitStats(h, idx[h.id], ps, pe, today); })));

    var highlights = [], struggles = [];
    var scored = rows.filter(function (x) { return x.pct !== null; });
    var byPct = scored.slice().sort(function (a, b) { return b.pct - a.pct; });
    if (byPct.length && byPct[0].pct >= 0.8) highlights.push('Strongest habit: ' + byPct[0].emoji + ' ' + byPct[0].name + ' at ' + pctText(byPct[0].pct));
    var streaky = rows.filter(function (x) { return x.streak; }).sort(function (a, b) { return b.streak - a.streak; });
    if (streaky.length && streaky[0].streak >= 5) highlights.push('Longest streak: ' + streaky[0].emoji + ' ' + streaky[0].name + ', ' + plural(streaky[0].streak, 'day', 'days') + ' in a row');
    var deltas = scored.filter(function (x) { return x.prevPct !== null; }).map(function (x) { return { x: x, d: x.pct - x.prevPct }; }).sort(function (a, b) { return b.d - a.d; });
    if (deltas.length && deltas[0].d >= 0.1) highlights.push('Most improved: ' + deltas[0].x.emoji + ' ' + deltas[0].x.name + ', up ' + Math.round(deltas[0].d * 100) + ' points on ' + monthName(pm));
    if (overall !== null && prevOverall !== null && overall - prevOverall >= 0.05) highlights.push('Overall completion up ' + Math.round((overall - prevOverall) * 100) + ' points on ' + monthName(pm));
    if (byPct.length >= 2 && byPct[byPct.length - 1].pct < 0.6) {
      var w = byPct[byPct.length - 1];
      struggles.push('Hardest habit: ' + w.emoji + ' ' + w.name + ' at ' + pctText(w.pct));
    } else if (byPct.length === 1 && byPct[0].pct < 0.6) struggles.push('Hardest habit: ' + byPct[0].emoji + ' ' + byPct[0].name + ' at ' + pctText(byPct[0].pct));
    var drops = deltas.slice().reverse();
    if (drops.length && drops[0].d <= -0.1) struggles.push('Slipped: ' + drops[0].x.emoji + ' ' + drops[0].x.name + ', down ' + Math.round(-drops[0].d * 100) + ' points on ' + monthName(pm));
    if (overall !== null && prevOverall !== null && prevOverall - overall >= 0.05) struggles.push('Overall completion down ' + Math.round((prevOverall - overall) * 100) + ' points on ' + monthName(pm));
    // Which weekday has the most misses?
    var missByDay = [0, 0, 0, 0, 0, 0, 0], totalMiss = 0;
    habits.forEach(function (h) {
      if (isFlexible(h)) return;
      var by = idx[h.id] || {};
      for (var d = maxD(start, h.createdAt); d <= minD(end, addDays(today, -1)); d = addDays(d, 1)) {
        if (!isDue(h, d)) continue;
        var st = statusOf(by[d]);
        if (st !== 'done' && st !== 'skip') { missByDay[dow(d)]++; totalMiss++; }
      }
    });
    if (totalMiss >= 4) {
      var worst = 0;
      for (var k = 1; k < 7; k++) if (missByDay[k] > missByDay[worst]) worst = k;
      if (missByDay[worst] / totalMiss >= 0.25) struggles.push('Most misses happen on ' + DAYS[worst] + 's (' + missByDay[worst] + ' of ' + totalMiss + ')');
    }

    var fin = financeSummary(data.finance && data.finance[userId], start, end);
    if (fin && fin.weeks) {
      if (fin.mode === 'exact') {
        if (fin.change !== null && fin.change > 0) highlights.push('Savings up ' + money(fin.change) + ' this month');
        if (fin.change !== null && fin.change < 0) struggles.push('Savings down ' + money(-fin.change) + ' this month');
      } else if (fin.savingsChangePct !== null) {
        (fin.savingsChangePct >= 0 ? highlights : struggles).push('Savings ' + (fin.savingsChangePct >= 0 ? 'up ' : 'down ') + Math.abs(Math.round(fin.savingsChangePct)) + '% this month');
      }
      if (fin.weeksOver === 0) highlights.push('Stayed under the spending limit every week');
      else if (fin.weeksOver) struggles.push('Over the spending limit in ' + plural(fin.weeksOver, 'week', 'weeks'));
    }

    var statusFor = {};
    (data.goalStatus || []).forEach(function (s) { if (s.month === month) statusFor[s.goalId] = s; });
    var goals = (data.goals || []).filter(function (g) { return g.userId === userId && g.year === +month.slice(0, 4) && !g.archived; }).map(function (g) {
      var st = statusFor[g.id];
      return { title: g.title, category: g.category, target: g.target, unit: g.unit, progress: g.progress, pace: g.pace, pct: g.target ? Math.min(1, g.progress / g.target) : null, status: st ? st.status : '', note: st ? st.note : '' };
    }).sort(function (a, b) { return CATEGORY_IDS.indexOf(a.category) - CATEGORY_IDS.indexOf(b.category); });
    var missingCats = CATEGORIES.filter(function (c) { return !goals.some(function (g) { return g.category === c.id; }); });
    if (missingCats.length && (data.goals || []).some(function (g) { return g.userId === userId; })) {
      struggles.push('No ' + month.slice(0, 4) + ' goal yet for: ' + missingCats.map(function (c) { return c.name; }).join(', '));
    }
    goals.forEach(function (g) {
      if (g.status === 'on') highlights.push('On track: ' + g.title);
      if (g.status === 'off') struggles.push('Off track: ' + g.title);
    });
    var rocks = (data.rocks || []).filter(function (r) { return r.userId === userId && r.month === month; });
    var rocksDone = rocks.filter(function (r) { return r.result === 'done'; }).length;
    if (rocksDone) highlights.push(plural(rocksDone, 'rock', 'rocks') + ' completed');
    var missedRocks = rocks.filter(function (r) { return r.result === 'missed'; });
    if (missedRocks.length) struggles.push('Missed rock' + (missedRocks.length > 1 ? 's' : '') + ': ' + missedRocks.map(function (r) { return r.title; }).join('; '));

    var note = (data.mentorNotes || []).filter(function (n) { return n.menteeId === userId && n.month === month && n.note; })[0];
    var mentor = note ? data.users.filter(function (u) { return u.id === note.mentorId; })[0] : null;
    return {
      mentorNote: note ? { text: note.note, from: mentor ? mentor.name : 'Your mentor' } : null,
      user: { id: user.id, name: user.name }, month: month, monthLabel: monthLabel(month), prevMonthName: monthName(pm),
      complete: today > end, overall: overall, prevOverall: prevOverall, habits: rows.map(function (x) {
        return { name: x.name, emoji: x.emoji, schedule: x.schedule, pct: x.pct, prevPct: x.prevPct, streak: x.streak, done: x.stats.done, fail: x.stats.fail, skip: x.stats.skip, blank: x.stats.blank, shared: x.shared };
      }),
      highlights: highlights, struggles: struggles, finance: fin, goals: goals, rocks: rocks,
      leaderboard: leaderboard(data, start, end, today), awards: awards(data, month, today)
    };
  }

  var REPORT_CSS = [
    '.rp{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#2b1d14;font-size:14px;line-height:1.45}',
    '.rp h1{font-size:22px;margin:0 0 2px}.rp h2{font-size:16px;margin:22px 0 8px;color:#e8590c;border-bottom:2px solid #ffe3cf;padding-bottom:4px}',
    '.rp .rp-sub{color:#7a6556;margin:0 0 12px}.rp table{width:100%;border-collapse:collapse}.rp td,.rp th{padding:6px 4px;border-bottom:1px solid #f1e4da;text-align:left;vertical-align:middle}',
    '.rp th{font-size:12px;color:#7a6556;font-weight:600}.rp .rp-num{text-align:right;white-space:nowrap}',
    '.rp .rp-big{font-size:34px;font-weight:700;color:#e8590c}.rp .rp-bar{background:#f6e9df;height:8px;border-radius:4px;width:100%}',
    '.rp .rp-fill{background:#f76707;height:8px;border-radius:4px}.rp ul{margin:4px 0 0;padding-left:20px}.rp li{margin:3px 0}',
    '.rp .rp-cat{font-size:11px;font-weight:700;color:#e8590c;text-transform:uppercase;letter-spacing:.4px}.rp .rp-note{background:#fff4e6;border-left:4px solid #f76707;padding:10px 12px;border-radius:6px;margin:0}',
    '.rp .rp-good{color:#2b8a3e}.rp .rp-bad{color:#c92a2a}.rp .rp-muted{color:#7a6556}.rp .rp-award{padding:6px 0}'
  ].join('');

  function bar(p) {
    var w = p === null || p === undefined ? 0 : Math.max(0, Math.min(100, Math.round(p * 100)));
    return '<div class="rp-bar"><div class="rp-fill" style="width:' + w + '%"></div></div>';
  }
  function deltaText(p, prev) {
    if (p === null || prev === null || p === undefined || prev === undefined) return '';
    var d = Math.round((p - prev) * 100);
    if (!d) return '<span class="rp-muted">same</span>';
    return '<span class="' + (d > 0 ? 'rp-good' : 'rp-bad') + '">' + (d > 0 ? '▲ ' : '▼ ') + Math.abs(d) + '</span>';
  }
  var GOAL_STATUS = { on: 'On track', risk: 'At risk', off: 'Off track' };
  var ROCK_RESULT = { done: 'Done', partly: 'Partly', missed: 'Missed' };

  function renderReport(rep) {
    var h = [];
    h.push('<div class="rp">');
    h.push('<h1>' + esc(rep.user.name) + ': ' + esc(rep.monthLabel) + '</h1>');
    h.push('<p class="rp-sub">' + (rep.complete ? 'Monthly report' : 'Month in progress, so these numbers will change') + '</p>');
    h.push('<table><tr><td style="width:45%"><div class="rp-big">' + pctText(rep.overall) + '</div><div class="rp-muted">habits completed</div></td>');
    h.push('<td>' + (rep.prevOverall !== null ? esc(rep.prevMonthName) + ': ' + pctText(rep.prevOverall) + ' ' + deltaText(rep.overall, rep.prevOverall) : '') + '</td></tr></table>');

    if (rep.mentorNote) h.push('<h2>From ' + esc(rep.mentorNote.from) + '</h2><p class="rp-note">' + esc(rep.mentorNote.text).replace(/\n/g, '<br>') + '</p>');
    h.push('<h2>Highlights</h2>');
    h.push(rep.highlights.length ? '<ul>' + rep.highlights.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '<p class="rp-muted">Nothing stood out yet.</p>');
    h.push('<h2>Struggles</h2>');
    h.push(rep.struggles.length ? '<ul>' + rep.struggles.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '<p class="rp-muted">No big struggles. Nice.</p>');

    if (rep.habits.length) {
      h.push('<h2>Habits</h2><table><tr><th>Habit</th><th style="width:28%"></th><th class="rp-num">Done</th><th class="rp-num">vs ' + esc(rep.prevMonthName.slice(0, 3)) + '</th></tr>');
      rep.habits.forEach(function (x) {
        h.push('<tr><td>' + esc(x.emoji) + ' ' + esc(x.name) + '<div class="rp-muted" style="font-size:12px">' + esc(x.schedule) +
          (x.streak ? ', best run ' + x.streak + ' days' : '') + '</div></td><td>' + bar(x.pct) + '</td><td class="rp-num">' + pctText(x.pct) +
          '</td><td class="rp-num">' + deltaText(x.pct, x.prevPct) + '</td></tr>');
      });
      h.push('</table>');
    }

    if (rep.goals.length) {
      h.push('<h2>Yearly goals</h2><table>');
      rep.goals.forEach(function (g) {
        var prog = g.target ? thousands(g.progress) + ' of ' + thousands(g.target) + (g.unit ? ' ' + esc(g.unit) : '') : '';
        h.push('<tr><td>' + (g.category ? '<span class="rp-cat">' + esc(categoryOf(g.category).emoji + ' ' + categoryOf(g.category).name) + '</span><br>' : '') + esc(g.title) + (prog ? '<div class="rp-muted" style="font-size:12px">' + prog + ', pace ' + pctText(g.pace) + '</div>' : '') +
          (g.note ? '<div class="rp-muted" style="font-size:12px">' + esc(g.note) + '</div>' : '') + '</td><td style="width:28%">' + (g.target ? bar(g.pct) : '') +
          '</td><td class="rp-num">' + (GOAL_STATUS[g.status] ? '<span class="' + (g.status === 'on' ? 'rp-good' : g.status === 'off' ? 'rp-bad' : '') + '">' + GOAL_STATUS[g.status] + '</span>' : '<span class="rp-muted">Not rated</span>') + '</td></tr>');
      });
      h.push('</table>');
    }

    if (rep.rocks.length) {
      h.push('<h2>Monthly rocks</h2><table>');
      rep.rocks.forEach(function (r) {
        h.push('<tr><td>' + esc(r.title) + (r.note ? '<div class="rp-muted" style="font-size:12px">' + esc(r.note) + '</div>' : '') + '</td><td class="rp-num">' +
          (ROCK_RESULT[r.result] ? '<span class="' + (r.result === 'done' ? 'rp-good' : r.result === 'missed' ? 'rp-bad' : '') + '">' + ROCK_RESULT[r.result] + '</span>' : '<span class="rp-muted">Not marked</span>') + '</td></tr>');
      });
      h.push('</table>');
    }

    var f = rep.finance;
    if (f && f.weeks) {
      h.push('<h2>Money</h2><table>');
      if (f.mode === 'exact') {
        h.push('<tr><td>Savings</td><td class="rp-num">' + money(f.startSavings) + ' → ' + money(f.endSavings) + (f.change !== null ? ' (' + (f.change >= 0 ? '+' : '') + money(f.change) + ')' : '') + '</td></tr>');
        h.push('<tr><td>Spending</td><td class="rp-num">' + money(f.totalSpending) + ' total, ' + money(f.avgSpending) + ' a week</td></tr>');
        if (f.weeklyLimit) h.push('<tr><td>Weeks over the ' + money(f.weeklyLimit) + ' limit</td><td class="rp-num">' + f.weeksOver + ' of ' + f.weeks + '</td></tr>');
        if (f.savingsGoal) h.push('<tr><td>Savings goal (' + money(f.savingsGoal) + ')</td><td class="rp-num">' + (f.goalPct !== null ? f.goalPct + '%' : '–') + '</td></tr>');
      } else {
        h.push('<tr><td>Savings change</td><td class="rp-num">' + (f.savingsChangePct !== null ? (f.savingsChangePct >= 0 ? '+' : '') + Math.round(f.savingsChangePct) + '%' : '–') + '</td></tr>');
        if (f.avgSpendPct !== null) h.push('<tr><td>Average spending</td><td class="rp-num">' + f.avgSpendPct + '% of limit</td></tr>');
        if (f.weeksOver !== null) h.push('<tr><td>Weeks over limit</td><td class="rp-num">' + f.weeksOver + ' of ' + f.weeks + '</td></tr>');
        if (f.goalPct !== null) h.push('<tr><td>Savings goal</td><td class="rp-num">' + f.goalPct + '%</td></tr>');
      }
      h.push('</table>');
    }

    var a = rep.awards, aw = [];
    if (a.mvp) aw.push(['🏆 MVP', a.mvp]);
    if (a.mostImproved) aw.push(['📈 Most Improved', a.mostImproved]);
    if (a.rockStar) aw.push(['🪨 Rock Star', a.rockStar]);
    if (a.woodenSpoon) aw.push(['🥄 Wooden Spoon', a.woodenSpoon]);
    if (aw.length || rep.leaderboard.length) {
      h.push('<h2>Group</h2>');
      aw.forEach(function (x) { h.push('<div class="rp-award"><b>' + x[0] + ':</b> ' + esc(x[1].names.join(' and ')) + ' <span class="rp-muted">(' + esc(x[1].detail) + ')</span></div>'); });
      h.push('<table style="margin-top:8px">');
      rep.leaderboard.forEach(function (x, i) {
        h.push('<tr><td style="width:30px">' + (x.pct === null ? '' : i + 1) + '</td><td>' + esc(x.name) + '</td><td style="width:40%">' + bar(x.pct) + '</td><td class="rp-num">' + pctText(x.pct) + '</td></tr>');
      });
      h.push('</table><p class="rp-muted" style="font-size:12px">Group rankings only count habits shared with everyone.</p>');
    }
    h.push('</div>');
    return h.join('');
  }

  // ---------------------------------------------------------------- API
  function setting(env, key) {
    var row = env.db.get('Settings', key);
    return row && str(row.value) !== '' ? str(row.value) : DEFAULT_SETTINGS[key];
  }
  function allUsers(env) { return env.db.all('Users').map(norm.Users); }
  function activeUsers(env) { return allUsers(env).filter(function (u) { return u.active; }); }
  function getUser(env, id) { var r = env.db.get('Users', id); return r ? norm.Users(r) : null; }
  function getHabit(env, id) { var r = env.db.get('Habits', id); return r ? norm.Habits(r) : null; }
  function getGoal(env, id) { var r = env.db.get('Goals', id); return r ? norm.Goals(r) : null; }
  function allGroups(env) { return env.db.all('Groups').map(function (g) { return { id: str(g.id), name: str(g.name) }; }); }
  function groupName(env, id) { var g = env.db.get('Groups', id); return g ? str(g.name) : ''; }
  function groupMap(env) { var m = {}; allUsers(env).forEach(function (u) { m[u.id] = u.groupId; }); return m; }
  function hashPin(env, userId, pin) { return env.hash(env.salt + '|' + userId + '|' + pin); }
  function newToken(env) { return (env.uuid() + env.uuid()).replace(/-/g, ''); }
  function publicMe(u) {
    return {
      id: u.id, name: u.name, groupId: u.groupId, role: u.role, email: u.email, isAdmin: u.isAdmin, reminderHour: u.reminderHour,
      weeklyLimit: u.weeklyLimit, savingsGoal: u.savingsGoal, savingsGoalDate: u.savingsGoalDate, financeShare: u.financeShare
    };
  }
  // Ids a mentee may share with: other active mentees in the same group (the mentor sees everything anyway).
  function shareableIds(env, me) {
    var ids = {};
    activeUsers(env).forEach(function (u) { if (u.groupId === me.groupId && u.role === 'mentee' && u.id !== me.id) ids[u.id] = true; });
    return ids;
  }
  function normShare(env, v, me) {
    if (v === 'all') return 'all';
    var ids = shareableIds(env, me);
    var list = (Array.isArray(v) ? v : str(v).split(',')).map(String).filter(function (id) { return id && ids[id]; });
    return list.filter(function (x, i) { return list.indexOf(x) === i; }).join(',');
  }
  function needShare(v) { if (v === undefined || v === null) fail('Choose who can see this'); }
  function checkPin(pin) { if (!/^\d{4}$/.test(pin || '')) fail('PINs are 4 digits'); }
  function checkEmail(email) { if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail('That email address does not look right'); }
  function requireMentee(me) { if (me.role === 'mentor') fail('Mentors coach in Nudge and do not track their own habits, goals or money'); }
  function requireMentor(me) { if (me.role !== 'mentor') fail('Only a mentor can do that'); }
  function mentorOf(me, u) { return me.role === 'mentor' && u && u.groupId === me.groupId && u.role === 'mentee'; }
  // Admin can manage anyone. A mentor can manage mentees in their own group, but not the admin's account.
  function canManage(me, u) { return !!u && (me.isAdmin || (mentorOf(me, u) && !u.isAdmin)); }

  function auth(env, token) {
    var s = token ? env.db.get('Sessions', String(token)) : null;
    if (!s) fail('Please sign in again', 'auth');
    var u = getUser(env, s.userId);
    if (!u || !u.active) fail('Please sign in again', 'auth');
    return u;
  }

  function login(env, req) {
    var u = getUser(env, str(req.userId));
    if (!u || !u.active) fail('Pick your name first');
    var now = env.now();
    if (u.lockUntil && u.lockUntil > now) fail('Too many wrong PINs. Try again in 15 minutes.');
    if (hashPin(env, u.id, str(req.pin)) !== u.pinHash) {
      var n = u.failedAttempts + 1;
      if (n >= 5) env.db.put('Users', { id: u.id, failedAttempts: 0, lockUntil: new Date(Date.parse(now) + 15 * 60000).toISOString() });
      else env.db.put('Users', { id: u.id, failedAttempts: n });
      fail(n >= 5 ? 'Too many wrong PINs. Try again in 15 minutes.' : 'Wrong PIN, ' + plural(5 - n, 'try', 'tries') + ' left');
    }
    if (u.failedAttempts || u.lockUntil) env.db.put('Users', { id: u.id, failedAttempts: 0, lockUntil: '' });
    var token = newToken(env);
    env.db.put('Sessions', { id: token, userId: u.id, createdAt: now });
    return { token: token, me: publicMe(u) };
  }

  function bankView(env, userId) {
    var r = env.db.get('BankLinks', userId);
    if (!r) return null;
    var b = norm.BankLinks(r);
    return { linked: true, accounts: b.accounts, savingsAccounts: b.savingsAccounts, spendingAccounts: b.spendingAccounts, lastSync: b.lastSync, status: b.status, error: b.error };
  }

  function bootstrap(env, me) {
    var db = env.db, today = env.today(), year = +today.slice(0, 4);
    var users = activeUsers(env).filter(function (u) { return u.groupId === me.groupId; });
    var groupOf = groupMap(env);
    var viewer = { id: me.id, role: me.role, groupId: me.groupId };
    var since = addDays(today, -400);
    var allHabits = db.all('Habits').map(norm.Habits);
    var habits = allHabits.filter(function (h) { return canSee(h, viewer, groupOf); });
    var visible = {};
    habits.forEach(function (h) { visible[h.id] = true; });
    var allChecks = db.all('Checks').map(norm.Checks);
    var checks = allChecks.filter(function (c) { return visible[c.habitId] && c.date >= since; });
    var goals = db.all('Goals').map(norm.Goals).filter(function (g) { return canSee(g, viewer, groupOf) && g.year >= year - 1; }).map(function (g) {
      var p = goalProgress(g, allHabits, allChecks, today);
      var o = {};
      for (var k in g) o[k] = g[k];
      o.progress = p.progress; o.fromHabits = p.fromHabits; o.pace = p.pace;
      o.linkedHabitIds = p.linkedHabitIds.filter(function (id) { return visible[id]; });
      return o;
    });
    var goalIds = {};
    goals.forEach(function (g) { goalIds[g.id] = true; });
    var goalStatus = db.all('GoalStatus').map(norm.GoalStatus).filter(function (s) { return goalIds[s.goalId]; });
    var minMonth = addMonths(monthOf(today), -13);
    var rocks = db.all('Rocks').map(norm.Rocks).filter(function (r) { return canSee(r, viewer, groupOf) && r.month >= minMonth; });
    var fin = db.all('Finance').map(norm.Finance).filter(function (f) { return f.weekStart >= since; });
    var finance = {};
    users.forEach(function (u) {
      if (u.role === 'mentor') return;
      var mode = u.id === me.id || me.role === 'mentor' ? 'exact' : (u.financeShare[me.id] === 'exact' || u.financeShare[me.id] === 'trend' ? u.financeShare[me.id] : null);
      if (!mode) return;
      var v = financeView(fin.filter(function (f) { return f.userId === u.id; }), u, mode);
      v.bankLinked = !!db.get('BankLinks', u.id);
      finance[u.id] = v;
    });
    var encouragements = db.all('Encouragements').map(norm.Encouragements).filter(function (e) {
      return visible[e.habitId] && e.date >= addDays(today, -60) && (e.toUserId === me.id || e.fromUserId === me.id || me.role === 'mentor');
    });
    var mentorNotes = db.all('MentorNotes').map(norm.MentorNotes).filter(function (n) {
      return n.menteeId === me.id || (me.role === 'mentor' && groupOf[n.menteeId] === me.groupId);
    });
    return {
      today: today, groupName: groupName(env, me.groupId),
      me: publicMe(me), users: users.map(function (u) { return { id: u.id, name: u.name, role: u.role }; }),
      habits: habits, checks: checks, goals: goals, goalStatus: goalStatus, rocks: rocks, finance: finance,
      encouragements: encouragements, mentorNotes: mentorNotes, bank: me.role === 'mentee' ? bankView(env, me.id) : null
    };
  }

  // ---------------------------------------------------------------- bank link (Akahu personal apps)
  var AKAHU = 'https://api.akahu.io/v1';
  function akahuGet(env, tokens, path) {
    if (!env.http) fail('Bank linking is not available here');
    var r = env.http(AKAHU + path, { Authorization: 'Bearer ' + tokens.user, 'X-Akahu-Id': tokens.app });
    if (r.status === 401 || r.status === 403) fail('Akahu did not accept those codes. Check them at my.akahu.nz, or make new ones.', 'bank');
    if (r.status >= 400 || !r.json || r.json.success === false) fail('Akahu returned an error (' + r.status + '). Try again later.', 'bank');
    return r.json;
  }
  function akahuAccounts(env, tokens) {
    return (akahuGet(env, tokens, '/accounts').items || []).map(function (a) {
      return {
        id: String(a._id), name: str(a.name, 60), type: str(a.type), number: str(a.formatted_account),
        bank: a.connection && a.connection.name ? str(a.connection.name) : '',
        balance: a.balance && typeof a.balance.current === 'number' ? a.balance.current : null
      };
    });
  }
  function akahuTransactions(env, tokens, startIso, endIso) {
    var out = [], cursor = null, guard = 0;
    do {
      var j = akahuGet(env, tokens, '/transactions?start=' + encodeURIComponent(startIso) + '&end=' + encodeURIComponent(endIso) + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
      out = out.concat(j.items || []);
      cursor = j.cursor && j.cursor.next ? j.cursor.next : null;
    } while (cursor && ++guard < 40);
    return out;
  }
  function digits(s) { return String(s || '').replace(/\D/g, ''); }
  function bankTokens(env, userId) {
    var raw = env.secrets ? env.secrets.get('akahu:' + userId) : null;
    if (!raw) fail('Your bank is not linked', 'bank');
    return JSON.parse(raw);
  }

  /*
   * Pulls balances and this week's and last week's spending from Akahu.
   * Savings = current balance of the accounts picked as savings.
   * Spending = money out of the accounts picked as spending, leaving out transfers between your own accounts.
   * Weeks you have typed in yourself are never overwritten.
   */
  function syncBank(env, userId) {
    var linkRow = env.db.get('BankLinks', userId);
    if (!linkRow) fail('Your bank is not linked', 'bank');
    var link = norm.BankLinks(linkRow);
    var tokens = bankTokens(env, userId);
    try {
      var accounts = akahuAccounts(env, tokens);
      var today = env.today(), thisWeek = mondayOf(today), lastWeek = addDays(thisWeek, -7);
      var savings = null, own = {};
      accounts.forEach(function (a) {
        if (link.savingsAccounts.indexOf(a.id) >= 0 && a.balance !== null) savings = (savings || 0) + a.balance;
        if (a.number) own[digits(a.number)] = true;
      });
      var spend = {};
      spend[thisWeek] = 0; spend[lastWeek] = 0;
      if (link.spendingAccounts.length) {
        var tx = akahuTransactions(env, tokens, addDays(lastWeek, -1) + 'T00:00:00.000Z', new Date(Date.parse(env.now()) + 86400000).toISOString());
        tx.forEach(function (t) {
          if (link.spendingAccounts.indexOf(String(t._account)) < 0) return;
          var amt = Number(t.amount);
          if (!(amt < 0)) return;
          var other = t.meta && t.meta.other_account ? digits(t.meta.other_account) : '';
          if (other && own[other]) return;
          var d = env.localDate ? env.localDate(t.date) : String(t.date).slice(0, 10);
          var w = mondayOf(d);
          if (spend[w] !== undefined) spend[w] += -amt;
        });
      }
      [lastWeek, thisWeek].forEach(function (w) {
        var id = userId + '|' + w, ex = env.db.get('Finance', id);
        if (ex && ex.source !== 'bank') return;
        var row = { id: id, userId: userId, weekStart: w, source: 'bank', updatedAt: env.now() };
        row.spending = link.spendingAccounts.length ? Math.round(spend[w] * 100) / 100 : '';
        if (w === thisWeek) row.savings = savings === null ? '' : Math.round(savings * 100) / 100;
        else if (!ex) row.savings = '';
        env.db.put('Finance', row);
      });
      env.db.put('BankLinks', { id: userId, accounts: JSON.stringify(accounts), lastSync: env.now(), status: 'ok', error: '' });
    } catch (e) {
      env.db.put('BankLinks', { id: userId, lastSync: env.now(), status: 'error', error: String(e.userMessage || e.message || e).slice(0, 200) });
      throw e;
    }
  }
  function syncAllBanks(env) {
    var done = 0, failed = 0;
    var active = {};
    activeUsers(env).forEach(function (u) { active[u.id] = true; });
    env.db.all('BankLinks').forEach(function (b) {
      if (!active[b.id]) return;
      try { syncBank(env, b.id); done++; } catch (e) { failed++; }
    });
    return { done: done, failed: failed };
  }

  // ---------------------------------------------------------------- people and groups
  function peopleList(env, me) {
    var groups = {};
    allGroups(env).forEach(function (g) { groups[g.id] = g.name; });
    return allUsers(env).filter(function (u) { return me.isAdmin || u.groupId === me.groupId; }).map(function (u) {
      return { id: u.id, name: u.name, email: u.email, active: u.active, isAdmin: u.isAdmin, role: u.role, groupId: u.groupId, groupName: groups[u.groupId] || '', canManage: canManage(me, u) && u.id !== me.id };
    });
  }
  function activeMentor(env, groupId, exceptId) {
    return activeUsers(env).filter(function (u) { return u.groupId === groupId && u.role === 'mentor' && u.id !== exceptId; })[0] || null;
  }

  var SCHEDULES = ['daily', 'weekdays', 'perWeek', 'perMonth'];

  var actions = {
    bootstrap: function (env, me) { return bootstrap(env, me); },

    logout: function (env, me, req) { env.db.remove('Sessions', String(req.token)); return {}; },

    saveCheck: function (env, me, req) {
      var h = getHabit(env, str(req.habitId));
      if (!h || h.userId !== me.id) fail('Habit not found');
      var today = env.today(), date = str(req.date);
      if (!isDate(date) || date > today || date < addDays(today, -2)) fail('You can only fill in today and the 2 days before');
      var status = str(req.status);
      if (['', 'done', 'fail', 'skip'].indexOf(status) < 0) fail('Unknown status');
      var value = '';
      if (req.value !== '' && req.value !== null && req.value !== undefined) {
        value = num(req.value);
        if (value === null || value < 0) fail('Enter a valid number');
      }
      var comment = str(req.comment, 500);
      var id = h.id + '|' + date;
      if (!status && !comment && value === '') { env.db.remove('Checks', id); return { check: null }; }
      var row = { id: id, habitId: h.id, userId: me.id, date: date, status: status, value: value, comment: comment, updatedAt: env.now() };
      env.db.put('Checks', row);
      return { check: norm.Checks(row) };
    },

    saveHabit: function (env, me, req) {
      requireMentee(me);
      var x = req.habit || {};
      var existing = x.id ? getHabit(env, str(x.id)) : null;
      if (x.id && (!existing || existing.userId !== me.id)) fail('Habit not found');
      var name = str(x.name, 60);
      if (!name) fail('Give the habit a name');
      if (SCHEDULES.indexOf(x.schedule) < 0) fail('Choose how often');
      var days = (Array.isArray(x.days) ? x.days : []).map(Number).filter(function (d) { return d >= 0 && d <= 6; });
      if (x.schedule === 'weekdays' && !days.length) fail('Pick at least one day');
      var flex = x.schedule === 'perWeek' || x.schedule === 'perMonth';
      var timesPer = num(x.timesPer, 1);
      var maxTimes = x.schedule === 'perWeek' ? 7 : 31;
      if (flex && (timesPer < 1 || timesPer > maxTimes || Math.round(timesPer) !== timesPer)) fail('Times must be between 1 and ' + maxTimes);
      var target = '';
      if (x.target !== '' && x.target !== null && x.target !== undefined) {
        target = num(x.target);
        if (!(target > 0)) fail('The number target must be more than 0');
      }
      var goalId = str(x.goalId);
      if (goalId) { var g = getGoal(env, goalId); if (!g || g.userId !== me.id) fail('Goal not found'); }
      needShare(x.shareWith);
      var row = {
        id: existing ? existing.id : env.uuid(), userId: me.id, name: name, emoji: str(x.emoji, 8) || '✅',
        schedule: x.schedule, days: x.schedule === 'weekdays' ? days.join(',') : '', timesPer: flex ? timesPer : '',
        target: target, unit: target === '' ? '' : str(x.unit, 20), goalId: goalId, shareWith: normShare(env, x.shareWith, me)
      };
      if (!existing) { row.archived = 'false'; row.archivedAt = ''; row.createdAt = env.today(); row.sort = Date.now(); }
      env.db.put('Habits', row);
      return { habit: norm.Habits(env.db.get('Habits', row.id)) };
    },

    archiveHabit: function (env, me, req) {
      var h = getHabit(env, str(req.id));
      if (!h || h.userId !== me.id) fail('Habit not found');
      var on = req.archived !== false;
      env.db.put('Habits', { id: h.id, archived: on ? 'true' : 'false', archivedAt: on ? env.today() : '' });
      return { habit: norm.Habits(env.db.get('Habits', h.id)) };
    },

    saveFinance: function (env, me, req) {
      requireMentee(me);
      var ws = str(req.weekStart), thisWeek = mondayOf(env.today());
      if (!isDate(ws) || mondayOf(ws) !== ws) fail('Pick a week');
      if (ws > thisWeek || ws < addDays(thisWeek, -28)) fail('You can only enter this week and the 4 weeks before');
      var savings = req.savings === '' || req.savings === null || req.savings === undefined ? '' : num(req.savings);
      var spending = req.spending === '' || req.spending === null || req.spending === undefined ? '' : num(req.spending);
      if (savings === null || spending === null || (spending !== '' && spending < 0)) fail('Enter valid amounts');
      if (savings === '' && spending === '') { env.db.remove('Finance', me.id + '|' + ws); return {}; }
      env.db.put('Finance', { id: me.id + '|' + ws, userId: me.id, weekStart: ws, savings: savings, spending: spending, source: 'manual', updatedAt: env.now() });
      return {};
    },

    saveFinanceSettings: function (env, me, req) {
      requireMentee(me);
      var lim = req.weeklyLimit === '' || req.weeklyLimit == null ? '' : num(req.weeklyLimit);
      var goal = req.savingsGoal === '' || req.savingsGoal == null ? '' : num(req.savingsGoal);
      if (lim === null || goal === null || (lim !== '' && lim < 0)) fail('Enter valid amounts');
      var date = str(req.savingsGoalDate);
      if (date && !isDate(date)) fail('Pick a valid date');
      var share = {}, ids = shareableIds(env, me);
      var raw = req.financeShare || {};
      Object.keys(raw).forEach(function (k) { if (ids[k] && (raw[k] === 'exact' || raw[k] === 'trend')) share[k] = raw[k]; });
      env.db.put('Users', { id: me.id, weeklyLimit: lim, savingsGoal: goal, savingsGoalDate: date, financeShare: JSON.stringify(share) });
      return { me: publicMe(getUser(env, me.id)) };
    },

    saveGoal: function (env, me, req) {
      requireMentee(me);
      var x = req.goal || {}, year = +env.today().slice(0, 4);
      var existing = x.id ? getGoal(env, str(x.id)) : null;
      if (x.id && (!existing || existing.userId !== me.id)) fail('Goal not found');
      var title = str(x.title, 100);
      if (!title) fail('Give the goal a title');
      var category = str(x.category) || (existing ? existing.category : '');
      if (CATEGORY_IDS.indexOf(category) < 0) fail('Pick a category');
      var gy = existing ? existing.year : num(x.year, year);
      if (!existing && gy !== year && gy !== year + 1) fail('Goals can be for this year or next year');
      var target = x.target === '' || x.target == null ? '' : num(x.target);
      if (target !== '' && !(target > 0)) fail('The target must be more than 0');
      var mp = x.manualProgress === '' || x.manualProgress == null ? 0 : num(x.manualProgress);
      if (mp === null) fail('Enter a valid number for progress');
      needShare(x.shareWith);
      var row = { id: existing ? existing.id : env.uuid(), userId: me.id, year: gy, category: category, title: title, why: str(x.why, 300), target: target, unit: target === '' ? '' : str(x.unit, 20), manualProgress: mp, shareWith: normShare(env, x.shareWith, me) };
      if (!existing) { row.archived = 'false'; row.createdAt = env.now(); }
      env.db.put('Goals', row);
      return { id: row.id };
    },

    archiveGoal: function (env, me, req) {
      var g = getGoal(env, str(req.id));
      if (!g || g.userId !== me.id) fail('Goal not found');
      env.db.put('Goals', { id: g.id, archived: 'true' });
      return {};
    },

    saveGoalStatus: function (env, me, req) {
      var g = getGoal(env, str(req.goalId));
      if (!g || g.userId !== me.id) fail('Goal not found');
      var m = str(req.month), cur = monthOf(env.today());
      if (m !== cur && m !== addMonths(cur, -1)) fail('You can rate this month or last month');
      var status = str(req.status);
      if (['', 'on', 'risk', 'off'].indexOf(status) < 0) fail('Unknown status');
      env.db.put('GoalStatus', { id: g.id + '|' + m, goalId: g.id, userId: me.id, month: m, status: status, note: str(req.note, 300), updatedAt: env.now() });
      return {};
    },

    saveRock: function (env, me, req) {
      requireMentee(me);
      var x = req.rock || {}, cur = monthOf(env.today());
      var existingRaw = x.id ? env.db.get('Rocks', str(x.id)) : null;
      var existing = existingRaw ? norm.Rocks(existingRaw) : null;
      if (x.id && (!existing || existing.userId !== me.id)) fail('Rock not found');
      var m = existing ? existing.month : str(x.month);
      if (!existing && m !== cur && m !== addMonths(cur, 1)) fail('Rocks can be set for this month or next month');
      if (existing && m < addMonths(cur, -1)) fail('That month is closed');
      if (!existing) {
        var count = env.db.all('Rocks').filter(function (r) { return r.userId === me.id && r.month === m; }).length;
        if (count >= 3) fail('You already have 3 rocks for ' + monthName(m));
      }
      var title = str(x.title, 100);
      if (!title) fail('Give the rock a title');
      var result = str(x.result);
      if (['', 'done', 'partly', 'missed'].indexOf(result) < 0) fail('Unknown result');
      var goalId = str(x.goalId);
      if (goalId) { var g = getGoal(env, goalId); if (!g || g.userId !== me.id) fail('Goal not found'); }
      needShare(x.shareWith);
      var row = { id: existing ? existing.id : env.uuid(), userId: me.id, month: m, title: title, goalId: goalId, result: result, note: str(x.note, 300), shareWith: normShare(env, x.shareWith, me) };
      if (!existing) row.createdAt = env.now();
      env.db.put('Rocks', row);
      return { id: row.id };
    },

    deleteRock: function (env, me, req) {
      var r = env.db.get('Rocks', str(req.id));
      if (!r || r.userId !== me.id) fail('Rock not found');
      env.db.remove('Rocks', r.id);
      return {};
    },

    saveProfile: function (env, me, req) {
      var email = str(req.email, 120);
      checkEmail(email);
      var hour = req.reminderHour === '' || req.reminderHour == null ? '' : num(req.reminderHour);
      if (hour !== '' && (hour === null || hour < 0 || hour > 23)) fail('Pick a reminder time');
      var row = { id: me.id, email: email, reminderHour: hour };
      if (req.newPin) {
        checkPin(req.newPin);
        if (hashPin(env, me.id, str(req.currentPin)) !== me.pinHash) fail('Your current PIN is wrong');
        row.pinHash = hashPin(env, me.id, req.newPin);
      }
      env.db.put('Users', row);
      return { me: publicMe(getUser(env, me.id)) };
    },

    // ---- mentor
    encourage: function (env, me, req) {
      requireMentor(me);
      var h = getHabit(env, str(req.habitId));
      if (!h || !mentorOf(me, getUser(env, h.userId))) fail('Habit not found');
      var date = str(req.date), today = env.today();
      if (!isDate(date) || date > today || date < addDays(today, -14)) fail('You can encourage check-ins from the last 2 weeks');
      var emoji = str(req.emoji, 8), text = str(req.text, 200);
      var id = h.id + '|' + date + '|' + me.id;
      if (!emoji && !text) { env.db.remove('Encouragements', id); return {}; }
      env.db.put('Encouragements', { id: id, habitId: h.id, date: date, toUserId: h.userId, fromUserId: me.id, emoji: emoji, text: text, createdAt: env.now() });
      return { encouragement: norm.Encouragements(env.db.get('Encouragements', id)) };
    },

    deleteEncouragement: function (env, me, req) {
      var e = env.db.get('Encouragements', str(req.id));
      if (!e || e.fromUserId !== me.id) fail('Not found');
      env.db.remove('Encouragements', e.id);
      return {};
    },

    saveMentorNote: function (env, me, req) {
      requireMentor(me);
      var u = getUser(env, str(req.menteeId));
      if (!mentorOf(me, u)) fail('That person is not in your group');
      var m = str(req.month), cur = monthOf(env.today());
      if (m !== cur && m !== addMonths(cur, -1)) fail('You can write notes for this month or last month');
      var note = str(req.note, 2000);
      env.db.put('MentorNotes', { id: u.id + '|' + m, menteeId: u.id, mentorId: me.id, month: m, note: note, updatedAt: env.now() });
      return {};
    },

    // ---- people and groups (admin: everyone; mentor: their own mentees)
    managePeople: function (env, me) {
      if (!me.isAdmin && me.role !== 'mentor') fail('Only the admin or a mentor can do that');
      return { people: peopleList(env, me), groups: me.isAdmin ? allGroups(env) : allGroups(env).filter(function (g) { return g.id === me.groupId; }) };
    },

    addUser: function (env, me, req) {
      if (!me.isAdmin && me.role !== 'mentor') fail('Only the admin or a mentor can add people');
      var groupId = me.isAdmin ? str(req.groupId) : me.groupId;
      var role = me.isAdmin && req.role === 'mentor' ? 'mentor' : 'mentee';
      if (!env.db.get('Groups', groupId)) fail('Pick a group');
      var name = str(req.name, 30);
      if (!name) fail('Enter a name');
      if (activeUsers(env).some(function (u) { return u.name.toLowerCase() === name.toLowerCase(); })) fail('Someone is already called ' + name + '. Add a surname initial.');
      if (role === 'mentor' && activeMentor(env, groupId)) fail('This group already has a mentor');
      if (role === 'mentee' && activeUsers(env).filter(function (u) { return u.groupId === groupId && u.role === 'mentee'; }).length >= 10) fail('A group can have up to 10 mentees');
      checkPin(req.pin);
      var email = str(req.email, 120);
      checkEmail(email);
      var id = env.uuid().slice(0, 8);
      env.db.put('Users', { id: id, name: name, groupId: groupId, role: role, email: email, pinHash: hashPin(env, id, req.pin), isAdmin: 'false', active: 'true', reminderHour: email && role === 'mentee' ? 20 : '', failedAttempts: 0, financeShare: '{}', createdAt: env.now() });
      return { id: id };
    },

    resetPin: function (env, me, req) {
      var u = getUser(env, str(req.userId));
      if (!canManage(me, u)) fail('You cannot reset that PIN');
      checkPin(req.pin);
      env.db.put('Users', { id: u.id, pinHash: hashPin(env, u.id, req.pin), failedAttempts: 0, lockUntil: '' });
      env.db.all('Sessions').filter(function (s) { return s.userId === u.id; }).forEach(function (s) { env.db.remove('Sessions', s.id); });
      return {};
    },

    setActive: function (env, me, req) {
      var u = getUser(env, str(req.userId));
      if (!canManage(me, u)) fail('You cannot change that person');
      if (u.id === me.id) fail('You cannot remove yourself');
      if (req.active && u.role === 'mentor' && activeMentor(env, u.groupId, u.id)) fail('That group already has a mentor');
      env.db.put('Users', { id: u.id, active: req.active ? 'true' : 'false' });
      return {};
    },

    addGroup: function (env, me, req) {
      if (!me.isAdmin) fail('Only the admin can add groups');
      var name = str(req.name, 40);
      if (!name) fail('Enter a group name');
      var id = 'g' + env.uuid().slice(0, 7);
      env.db.put('Groups', { id: id, name: name, createdAt: env.now() });
      return { id: id };
    },

    renameGroup: function (env, me, req) {
      var g = env.db.get('Groups', str(req.id));
      if (!g) fail('Group not found');
      if (!me.isAdmin && !(me.role === 'mentor' && me.groupId === g.id)) fail('Only the admin or this group\'s mentor can rename it');
      var name = str(req.name, 40);
      if (!name) fail('Enter a group name');
      env.db.put('Groups', { id: g.id, name: name });
      return {};
    },

    // ---- bank link
    bankConnect: function (env, me, req) {
      requireMentee(me);
      var app = str(req.appToken), user = str(req.userToken);
      if (!/^app_token_\w+$/.test(app) || !/^user_token_\w+$/.test(user)) fail('Paste both codes from my.akahu.nz. One starts with app_token_ and the other with user_token_');
      var tokens = { app: app, user: user };
      var accounts = akahuAccounts(env, tokens);
      if (!accounts.length) fail('Akahu has no accounts for you yet. Connect your bank at my.akahu.nz first.');
      env.secrets.set('akahu:' + me.id, JSON.stringify(tokens));
      var sav = accounts.filter(function (a) { return /SAVINGS|KIWISAVER|TERMDEPOSIT/.test(a.type); }).map(function (a) { return a.id; });
      var spend = accounts.filter(function (a) { return /CHECKING|CREDITCARD/.test(a.type); }).map(function (a) { return a.id; });
      env.db.put('BankLinks', { id: me.id, accounts: JSON.stringify(accounts), savingsAccounts: sav.join(','), spendingAccounts: spend.join(','), lastSync: '', status: 'connected', error: '' });
      return { bank: bankView(env, me.id) };
    },

    bankSave: function (env, me, req) {
      requireMentee(me);
      var link = env.db.get('BankLinks', me.id);
      if (!link) fail('Your bank is not linked', 'bank');
      var known = {};
      norm.BankLinks(link).accounts.forEach(function (a) { known[a.id] = true; });
      function pick(list) { return (Array.isArray(list) ? list : []).map(String).filter(function (id) { return known[id]; }).join(','); }
      env.db.put('BankLinks', { id: me.id, savingsAccounts: pick(req.savingsAccounts), spendingAccounts: pick(req.spendingAccounts) });
      syncBank(env, me.id);
      return { bank: bankView(env, me.id) };
    },

    bankSync: function (env, me) {
      requireMentee(me);
      syncBank(env, me.id);
      return { bank: bankView(env, me.id) };
    },

    bankUnlink: function (env, me) {
      if (env.secrets) env.secrets.del('akahu:' + me.id);
      env.db.remove('BankLinks', me.id);
      return {};
    }
  };

  function handle(env, req) {
    req = req || {};
    var action = String(req.action || '');
    if (action === 'users') {
      var groups = allGroups(env);
      return {
        users: activeUsers(env).map(function (u) { return { id: u.id, name: u.name, groupId: u.groupId, role: u.role }; }),
        groups: groups
      };
    }
    if (action === 'login') return login(env, req);
    if (!actions[action]) fail('Unknown action');
    var me = auth(env, req.token);
    return actions[action](env, me, req);
  }

  // ---------------------------------------------------------------- scheduled jobs (used by Apps Script)
  function nudgesDue(env) {
    var today = env.today(), hour = env.hour();
    var habits = env.db.all('Habits').map(norm.Habits).filter(function (h) { return !h.archived && !isFlexible(h) && isDue(h, today) && h.createdAt <= today; });
    var filled = {};
    env.db.all('Checks').forEach(function (c) { if (c.date === today) filled[c.habitId] = true; });
    return activeUsers(env).filter(function (u) {
      return u.role === 'mentee' && u.email && u.reminderHour === hour && u.lastNudge !== today;
    }).map(function (u) {
      return { user: u, pending: habits.filter(function (h) { return h.userId === u.id && !filled[h.id]; }) };
    }).filter(function (x) { return x.pending.length; });
  }

  function emailButton(env) {
    var app = setting(env, 'appUrl');
    return app ? '<p><a href="' + esc(app) + '" style="background:#f76707;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;display:inline-block">Open Nudge</a></p>' : '';
  }
  function emailWrap(inner) { return '<div style="font-family:Arial,sans-serif;font-size:15px;color:#2b1d14">' + inner + '</div>'; }

  function nudgeEmail(env, item) {
    var list = item.pending.map(function (h) { return '<li>' + esc(h.emoji) + ' ' + esc(h.name) + '</li>'; }).join('');
    return {
      subject: 'Nudge: ' + plural(item.pending.length, 'habit', 'habits') + ' still to fill in today',
      html: emailWrap('<p>Hi ' + esc(item.user.name) + ',</p><p>A friendly nudge. These are still blank for today:</p><ul>' + list + '</ul>' + emailButton(env) +
        '<p style="color:#7a6556;font-size:13px">You can change or turn off this reminder in Nudge under Settings.</p>')
    };
  }

  function reportPdf(rep, name) {
    return { name: name, html: '<html><head><meta charset="utf-8"><style>body{margin:24px}' + REPORT_CSS + '</style></head><body>' + renderReport(rep) + '</body></html>' };
  }

  function monthlyJobs(env) {
    var today = env.today(), day = +today.slice(8, 10), cur = monthOf(today), last = addMonths(cur, -1);
    var jobs = [], sent = {};
    env.db.all('Reports').forEach(function (r) { sent[r.id] = true; });
    var joined = function (u) { return !u.createdAt || u.createdAt.slice(0, 10) <= monthEnd(last); };
    var everyone = activeUsers(env);
    var mentees = everyone.filter(function (u) { return u.role === 'mentee' && joined(u); });
    var mentors = everyone.filter(function (u) { return u.role === 'mentor' && u.email; });
    var button = emailButton(env);
    var hd = +setting(env, 'headsUpDay'), rd = +setting(env, 'reportDay');
    if (day >= hd && day < hd + 7) {
      mentees.filter(function (u) { return u.email; }).forEach(function (u) {
        var id = u.id + '|' + last + '|headsup';
        if (sent[id]) return;
        jobs.push({
          id: id, userId: u.id, month: last, kind: 'headsup', to: u.email,
          subject: 'Nudge: ' + monthName(last) + ' is done, time to wrap it up',
          html: emailWrap('<p>Hi ' + esc(u.name) + ',</p><p>' + monthName(last) + ' has ended. Before your review night, please open Nudge and:</p><ul>' +
            '<li>Rate each yearly goal for ' + monthName(last) + ' (on track, at risk or off track)</li><li>Mark your ' + monthName(last) + ' rocks as done, partly or missed</li>' +
            '<li>Set up to 3 rocks for ' + monthName(cur) + '</li><li>Fill in any missing weekly money entries</li></ul>' +
            '<p>Your report PDF arrives on the ' + ordinal(rd) + '.</p>' + button)
        });
      });
      mentors.forEach(function (m) {
        var id = m.id + '|' + last + '|headsup';
        if (sent[id]) return;
        jobs.push({
          id: id, userId: m.id, month: last, kind: 'headsup', to: m.email,
          subject: 'Nudge: write your ' + monthName(last) + ' notes',
          html: emailWrap('<p>Hi ' + esc(m.name) + ',</p><p>' + monthName(last) + ' has ended. Before the ' + ordinal(rd) + ', when the reports go out, open Nudge and write a short note for each mentee under <b>Insights &gt; Reports</b>. Your note appears in their report.</p>' + button)
        });
      });
    }
    if (day >= rd && day < rd + 7) {
      var cache = {};
      var dataFor = function (u) { return cache[u.id] || (cache[u.id] = bootstrap(env, u)); };
      mentees.filter(function (u) { return u.email; }).forEach(function (u) {
        var id = u.id + '|' + last + '|report';
        if (sent[id]) return;
        var rep = buildReport(dataFor(u), u.id, last, today);
        jobs.push({
          id: id, userId: u.id, month: last, kind: 'report', to: u.email,
          subject: 'Nudge report: ' + monthLabel(last),
          pdfs: [reportPdf(rep, 'Nudge ' + u.name + ' ' + monthLabel(last) + '.pdf')],
          html: emailWrap('<p>Hi ' + esc(u.name) + ',</p><p>Your Nudge report for ' + monthLabel(last) + ' is attached, ready for review night. You finished <b>' + pctText(rep.overall) + '</b> of your habits.</p>' + button)
        });
      });
      mentors.forEach(function (m) {
        var id = m.id + '|' + last + '|mentorreports';
        if (sent[id]) return;
        var mine = mentees.filter(function (u) { return u.groupId === m.groupId; });
        if (!mine.length) return;
        var data = dataFor(m), lines = [];
        var pdfs = mine.map(function (u) {
          var rep = buildReport(data, u.id, last, today);
          lines.push('<li>' + esc(u.name) + ': ' + pctText(rep.overall) + ' of habits</li>');
          return reportPdf(rep, 'Nudge ' + u.name + ' ' + monthLabel(last) + '.pdf');
        });
        jobs.push({
          id: id, userId: m.id, month: last, kind: 'mentorreports', to: m.email,
          subject: 'Nudge reports for ' + groupName(env, m.groupId) + ': ' + monthLabel(last),
          pdfs: pdfs,
          html: emailWrap('<p>Hi ' + esc(m.name) + ',</p><p>Here are your mentees\' reports for ' + monthLabel(last) + ':</p><ul>' + lines.join('') + '</ul>' + button)
        });
      });
    }
    return jobs;
  }
  function markJobSent(env, job) {
    env.db.put('Reports', { id: job.id, userId: job.userId, month: job.month, kind: job.kind, sentAt: env.now() });
  }

  // ---------------------------------------------------------------- pretend Akahu, for demo mode and tests
  function fakeAkahu(url, today) {
    var accounts = [
      { _id: 'acc_everyday', name: 'Everyday', type: 'CHECKING', formatted_account: '12-3456-0123456-00', connection: { name: 'Demo Bank' }, balance: { current: 1842.15, currency: 'NZD' } },
      { _id: 'acc_savings', name: 'Savings', type: 'SAVINGS', formatted_account: '12-3456-0123456-01', connection: { name: 'Demo Bank' }, balance: { current: 23415.6, currency: 'NZD' } },
      { _id: 'acc_card', name: 'Visa', type: 'CREDITCARD', formatted_account: '4321-****-****-9876', connection: { name: 'Demo Bank' }, balance: { current: -412.3, currency: 'NZD' } }
    ];
    if (/\/accounts$/.test(url.split('?')[0])) return { status: 200, json: { success: true, items: accounts } };
    var q = {};
    (url.split('?')[1] || '').split('&').forEach(function (kv) { var p = kv.split('='); q[p[0]] = decodeURIComponent(p[1] || ''); });
    var start = q.start.slice(0, 10), end = q.end.slice(0, 10), items = [], seed = 3;
    function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
    var shops = ['Countdown', 'New World', 'Z Energy', 'Coffee Supreme', 'Uber Eats', 'Mitre 10', 'Pak n Save'];
    for (var d = addDays(start, 1); d <= minD(end, today); d = addDays(d, 1)) {
      var n = 1 + Math.floor(rnd() * 3);
      for (var i = 0; i < n; i++) items.push({ _id: 'trans_' + d + i, _account: rnd() < 0.7 ? 'acc_everyday' : 'acc_card', date: d + 'T01:00:00.000Z', description: shops[Math.floor(rnd() * shops.length)], amount: -Math.round((8 + rnd() * 70) * 100) / 100, type: 'EFTPOS' });
      if (dow(d) === 1) items.push({ _id: 'trans_sav' + d, _account: 'acc_everyday', date: d + 'T02:00:00.000Z', description: 'Transfer to savings', amount: -250, type: 'TRANSFER', meta: { other_account: '12-3456-0123456-01' } });
    }
    return { status: 200, json: { success: true, items: items, cursor: { next: null } } };
  }

  // ---------------------------------------------------------------- in-memory database (demo mode and tests)
  function MemoryDB(initial) {
    this.t = initial || {};
    for (var k in TABLES) if (!this.t[k]) this.t[k] = [];
  }
  MemoryDB.prototype.all = function (table) { return this.t[table].slice(); };
  MemoryDB.prototype.get = function (table, id) {
    var key = TABLES[table][0], rows = this.t[table];
    for (var i = 0; i < rows.length; i++) if (rows[i][key] === id) return rows[i];
    return null;
  };
  MemoryDB.prototype.put = function (table, obj) {
    var key = TABLES[table][0], row = this.get(table, obj[key]);
    var clean = {};
    for (var k in obj) clean[k] = obj[k] === null || obj[k] === undefined ? '' : String(obj[k]);
    if (row) { for (var j in clean) row[j] = clean[j]; return row; }
    var fresh = {};
    TABLES[table].forEach(function (c) { fresh[c] = clean[c] !== undefined ? clean[c] : ''; });
    this.t[table].push(fresh);
    return fresh;
  };
  MemoryDB.prototype.remove = function (table, id) {
    var key = TABLES[table][0];
    this.t[table] = this.t[table].filter(function (r) { return r[key] !== id; });
  };

  // ---------------------------------------------------------------- demo data
  function seedDemo(env) {
    var seed = 7;
    function rnd() { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }
    var today = env.today(), db = env.db, start = addDays(today, -95), year = +today.slice(0, 4);
    var cur = monthOf(today), last = addMonths(cur, -1);
    db.put('Groups', { id: 'grp-a', name: 'The Crew (demo)', createdAt: env.now() });
    db.put('Groups', { id: 'grp-b', name: 'Second group (demo)', createdAt: env.now() });
    var people = [
      ['u-sam', 'Sam', 'grp-a', 'mentee', true], ['u-alex', 'Alex', 'grp-a', 'mentee', false], ['u-jordan', 'Jordan', 'grp-a', 'mentee', false],
      ['u-priya', 'Priya', 'grp-a', 'mentee', false], ['u-mia', 'Mia', 'grp-a', 'mentor', false],
      ['u-ben', 'Ben', 'grp-b', 'mentor', false], ['u-tama', 'Tama', 'grp-b', 'mentee', false], ['u-lucy', 'Lucy', 'grp-b', 'mentee', false]
    ];
    var created = addDays(today, -100) + 'T00:00:00.000Z';
    people.forEach(function (p) {
      db.put('Users', { id: p[0], name: p[1], groupId: p[2], role: p[3], email: '', pinHash: hashPin(env, p[0], '1234'), isAdmin: p[4], active: true, reminderHour: p[3] === 'mentee' ? 20 : '', failedAttempts: 0, financeShare: '{}', createdAt: created });
    });
    var goals = [
      ['g1', 'u-sam', 'moral', 'Read 6,000 pages', 'Grow in wisdom, less scrolling', 6000, 'pages', 4300, 'all'],
      ['g2', 'u-sam', 'financial', 'Save $15,000', 'House deposit', 15000, 'dollars', 12400, 'u-alex'],
      ['g3', 'u-sam', 'health', 'Run a half marathon', 'Prove I can', '', '', 0, 'all'],
      ['g7', 'u-sam', 'care', 'Volunteer 40 hours', 'Give back at the food bank', 40, 'hours', 31, 'all'],
      ['g4', 'u-alex', 'health', 'Gym 150 times', 'Get strong for summer', 150, 'sessions', 105, 'all'],
      ['g8', 'u-alex', 'family', 'Dinner with my parents every fortnight', '', 26, 'dinners', 20, 'all'],
      ['g5', 'u-jordan', 'moral', 'Learn conversational Spanish', 'Trip to Mexico', 300, 'lessons', 120, 'all'],
      ['g6', 'u-priya', 'health', 'Run 1,000 km', '', 1000, 'km', 640, 'all'],
      ['g9', 'u-priya', 'family', 'Call Mum every Sunday', '', 52, 'calls', 46, 'all'],
      ['g10', 'u-tama', 'health', 'Walk 2 million steps', '', 2000000, 'steps', 1700000, 'all']
    ];
    goals.forEach(function (g) {
      db.put('Goals', { id: g[0], userId: g[1], year: year, category: g[2], title: g[3], why: g[4], target: g[5], unit: g[6], manualProgress: g[7], shareWith: g[8], archived: false, createdAt: created });
    });
    var habits = [
      ['h1', 'u-sam', '💧', 'Drink 2L of water', 'daily', '', '', '', '', '', 'all', 0.92],
      ['h2', 'u-sam', '🏋️', 'Gym', 'perWeek', '', 3, '', '', '', 'all', 0.8],
      ['h3', 'u-sam', '📖', 'Read', 'daily', '', '', 20, 'pages', 'g1', 'all', 0.75],
      ['h4', 'u-sam', '📵', 'No phone after 10pm', 'weekdays', '0,1,2,3,4', '', '', '', '', 'u-alex', 0.6],
      ['h5', 'u-sam', '🧘', 'Meditate', 'perMonth', '', 12, '', '', '', '', 0.5],
      ['h6', 'u-alex', '🏋️', 'Gym', 'weekdays', '1,3,5', '', '', '', 'g4', 'all', 0.85],
      ['h7', 'u-alex', '🥗', 'Cook dinner at home', 'perWeek', '', 4, '', '', '', 'all', 0.7],
      ['h8', 'u-alex', '😴', 'In bed by 10:30', 'daily', '', '', '', '', '', 'u-sam', 0.6],
      ['h9', 'u-jordan', '🇪🇸', 'Spanish lesson', 'daily', '', '', '', '', 'g5', 'all', 0.6],
      ['h10', 'u-jordan', '🚶', 'Walk 10,000 steps', 'daily', '', '', 10000, 'steps', '', 'all', 0.5],
      ['h11', 'u-jordan', '🍺', 'No drinks on weeknights', 'weekdays', '1,2,3,4', '', '', '', '', 'all', 0.65],
      ['h12', 'u-priya', '🏃', 'Run', 'perWeek', '', 4, 5, 'km', 'g6', 'all', 0.85],
      ['h13', 'u-priya', '✍️', 'Journal', 'daily', '', '', '', '', '', 'all', 0.8],
      ['h14', 'u-priya', '🥦', 'Eat 5 veg', 'daily', '', '', '', '', '', 'all', 0.78],
      ['h15', 'u-tama', '🚶', 'Walk 10,000 steps', 'daily', '', '', '', '', 'g10', 'all', 0.8],
      ['h16', 'u-lucy', '📚', 'Study for an hour', 'weekdays', '1,2,3,4,5', '', '', '', '', 'all', 0.7]
    ];
    var comments = { done: ['Felt great', 'Done before work', 'Easy today', 'Smashed it 💪', 'Late but done'], fail: ['Too tired', 'Busy day at work', 'Forgot', 'Went out with friends'], skip: ['Sick', 'Travelling', 'Rest day'] };
    habits.forEach(function (h, hi) {
      var created = addDays(start, hi % 3 === 0 ? 0 : 10);
      db.put('Habits', { id: h[0], userId: h[1], emoji: h[2], name: h[3], schedule: h[4], days: h[5], timesPer: h[6], target: h[7], unit: h[8], goalId: h[9], shareWith: h[10], archived: false, archivedAt: '', createdAt: created, sort: hi });
      var hab = norm.Habits(db.get('Habits', h[0]));
      var rel = h[11];
      for (var d = created; d < today; d = addDays(d, 1)) {
        var flex = isFlexible(hab);
        if (!flex && !isDue(hab, d)) continue;
        var drift = (daysBetween(start, d) / 95 - 0.5) * (hi % 2 ? 0.15 : -0.1);
        var r = rnd(), st;
        if (flex) {
          var p = hab.schedule === 'perWeek' ? hab.timesPer / 7 : hab.timesPer / 30;
          if (r < p * (rel + 0.15) + drift / 3) st = 'done'; else continue;
        } else if (r < 0.04) st = 'skip';
        else if (r < rel + drift) st = 'done';
        else if (r < rel + drift + 0.12) continue;
        else st = 'fail';
        var val = '';
        if (hab.target) val = st === 'done' ? Math.round(hab.target * (1 + rnd() * 0.4)) : Math.round(hab.target * rnd() * 0.6);
        var cm = rnd() < 0.12 ? comments[st][Math.floor(rnd() * comments[st].length)] : '';
        db.put('Checks', { id: hab.id + '|' + d, habitId: hab.id, userId: hab.userId, date: d, status: st, value: val, comment: cm, updatedAt: env.now() });
      }
    });
    // Today: Sam has ticked a couple off already, others vary.
    [['h1', 'done', ''], ['h6', 'done', 'Leg day 🔥'], ['h13', 'done', ''], ['h14', 'done', ''], ['h9', 'fail', 'Long day, will catch up tomorrow']].forEach(function (x) {
      var hab = norm.Habits(db.get('Habits', x[0]));
      if (!isFlexible(hab) && !isDue(hab, today)) return;
      db.put('Checks', { id: x[0] + '|' + today, habitId: x[0], userId: hab.userId, date: today, status: x[1], value: '', comment: x[2], updatedAt: env.now() });
    });
    // Money: 14 weeks
    var fin = { 'u-sam': [11200, 420, 450], 'u-alex': [5400, 380, 400], 'u-jordan': [2100, 520, 450], 'u-priya': [18900, 300, 350] };
    Object.keys(fin).forEach(function (uid) {
      var bal = fin[uid][0], weekStart = addDays(mondayOf(today), -7 * 13);
      for (var w = 0; w < 14; w++) {
        var spend = Math.round(fin[uid][1] * (0.7 + rnd() * 0.6));
        bal = Math.round(bal + 150 + rnd() * 250 - (spend > fin[uid][2] ? 120 : 0));
        if (w === 13 && uid === 'u-sam') break;
        db.put('Finance', { id: uid + '|' + weekStart, userId: uid, weekStart: weekStart, savings: bal, spending: spend, source: uid === 'u-priya' ? 'bank' : 'manual', updatedAt: env.now() });
        weekStart = addDays(weekStart, 7);
      }
      db.put('Users', { id: uid, weeklyLimit: fin[uid][2], savingsGoal: { 'u-sam': 15000, 'u-alex': 8000, 'u-jordan': 5000, 'u-priya': 25000 }[uid], savingsGoalDate: year + '-12-31' });
    });
    db.put('Users', { id: 'u-sam', financeShare: JSON.stringify({ 'u-alex': 'exact', 'u-jordan': 'trend' }) });
    db.put('Users', { id: 'u-alex', financeShare: JSON.stringify({ 'u-sam': 'trend' }) });
    db.put('Users', { id: 'u-priya', financeShare: JSON.stringify({ 'u-sam': 'exact', 'u-alex': 'exact', 'u-jordan': 'exact' }) });
    // Goal statuses for last month, rocks for last month and this month
    [['g1', 'on'], ['g2', 'on'], ['g3', 'risk'], ['g7', 'on'], ['g4', 'on'], ['g8', 'risk'], ['g5', 'off'], ['g6', 'on'], ['g9', 'on']].forEach(function (x) {
      var g = db.get('Goals', x[0]);
      db.put('GoalStatus', { id: x[0] + '|' + last, goalId: x[0], userId: g.userId, month: last, status: x[1], note: '', updatedAt: env.now() });
    });
    var rocks = [
      ['r1', 'u-sam', last, 'Finish 2 books', 'g1', 'done'], ['r2', 'u-sam', last, 'Sign up for the half marathon', 'g3', 'partly'],
      ['r3', 'u-alex', last, 'Hit the gym 14 times', 'g4', 'done'], ['r4', 'u-alex', last, 'Meal prep every Sunday', '', 'done'],
      ['r5', 'u-jordan', last, '20 Spanish lessons', 'g5', 'missed'], ['r6', 'u-priya', last, 'Run 100 km this month', 'g6', 'done'],
      ['r7', 'u-sam', cur, 'Run 3 times a week', 'g3', ''], ['r8', 'u-sam', cur, 'No takeaways', 'g2', ''],
      ['r9', 'u-jordan', cur, 'Catch up 10 Spanish lessons', 'g5', ''], ['r10', 'u-alex', cur, 'Sleep by 10:30 every night', '', '']
    ];
    rocks.forEach(function (r) { db.put('Rocks', { id: r[0], userId: r[1], month: r[2], title: r[3], goalId: r[4], result: r[5], note: '', shareWith: 'all', createdAt: env.now() }); });
    // Mentor encouragement on a few of Sam's recent ticks, and last month's notes
    var cheers = [['💪', 'Great consistency!'], ['🔥', ''], ['👏', 'Keep it going']], k = 0;
    db.all('Checks').filter(function (c) { return c.userId === 'u-sam' && c.status === 'done' && c.date >= addDays(today, -4); }).slice(0, 3).forEach(function (c) {
      db.put('Encouragements', { id: c.habitId + '|' + c.date + '|u-mia', habitId: c.habitId, date: c.date, toUserId: 'u-sam', fromUserId: 'u-mia', emoji: cheers[k][0], text: cheers[k][1], createdAt: env.now() });
      k++;
    });
    db.put('MentorNotes', { id: 'u-sam|' + last, menteeId: 'u-sam', mentorId: 'u-mia', month: last, note: 'A strong month for reading and saving, well done. The gym has slipped, so let\'s plan your training days each Sunday night. Still need a Family goal for this year!', updatedAt: env.now() });
    db.put('MentorNotes', { id: 'u-jordan|' + last, menteeId: 'u-jordan', mentorId: 'u-mia', month: last, note: 'Tough month. Let\'s shrink the Spanish habit to 10 minutes so it is easy to win.', updatedAt: env.now() });
    // Priya's money comes from a (pretend) bank link
    var demoAccounts = fakeAkahu(AKAHU + '/accounts', today).json.items.map(function (a) {
      return { id: a._id, name: a.name, type: a.type, number: a.formatted_account, bank: a.connection.name, balance: a.balance.current };
    });
    db.put('BankLinks', { id: 'u-priya', accounts: JSON.stringify(demoAccounts), savingsAccounts: 'acc_savings', spendingAccounts: 'acc_everyday,acc_card', lastSync: env.now(), status: 'ok', error: '' });
    if (env.secrets) env.secrets.set('akahu:u-priya', JSON.stringify({ app: 'app_token_demo', user: 'user_token_demo' }));
    if (env.http) { try { syncBank(env, 'u-priya'); } catch (e) { /* demo only */ } }
  }

  return {
    TABLES: TABLES, DEFAULT_SETTINGS: DEFAULT_SETTINGS, WRITE_ACTIONS: WRITE_ACTIONS, NudgeError: NudgeError,
    handle: handle, isWrite: function (a) { return WRITE_ACTIONS.indexOf(a) >= 0; },
    nudgesDue: nudgesDue, nudgeEmail: nudgeEmail, markNudged: function (env, userId) { env.db.put('Users', { id: userId, lastNudge: env.today() }); },
    monthlyJobs: monthlyJobs, markJobSent: markJobSent, setting: setting, hashPin: hashPin, syncAllBanks: syncAllBanks,
    MemoryDB: MemoryDB, seedDemo: seedDemo, fakeAkahu: fakeAkahu, CATEGORIES: CATEGORIES, categoryOf: categoryOf,
    // stats + formatting used by the app
    habitStats: habitStats, ratio: ratio, combine: combine, indexChecks: indexChecks, isDue: isDue, isFlexible: isFlexible,
    bucketProgress: bucketProgress, currentStreak: currentStreak, longestStreak: longestStreak, scheduleText: scheduleText,
    leaderboard: leaderboard, awards: awards, financeSummary: financeSummary, buildReport: buildReport, renderReport: renderReport, REPORT_CSS: REPORT_CSS,
    // dates and text
    addDays: addDays, dow: dow, mondayOf: mondayOf, monthOf: monthOf, monthStart: monthStart, monthEnd: monthEnd, addMonths: addMonths,
    daysBetween: daysBetween, monthLabel: monthLabel, monthName: monthName, shortDate: shortDate, DAYS: DAYS, MONTHS: MONTHS,
    esc: esc, pctText: pctText, money: money, thousands: thousands, plural: plural
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = NudgeCore;
