// NYC Train Cal. Vanilla JS, no build step.
(function () {
  'use strict';

  var LINES = ['A', 'C', 'E', 'B', 'D', 'F', 'M', 'G', 'J', 'Z', 'L', 'N', 'Q', 'R', 'W',
    '1', '2', '3', '4', '5', '6', '7', 'S', 'SI'];
  var TZ = 'America/New_York';
  var INITIAL_ROWS = 12;

  // All user-facing copy lives here.
  var T = {
    lineName: function (l) {
      if (l === 'S') return 'S shuttle';
      if (l === 'SI') return 'Staten Island Railway';
      return l + ' train';
    },
    lineSub: 'Delays and planned work',
    // The same titles the server writes (crates/core/src/pages.rs).
    pageTitle: function (l) { return T.lineName(l) + ' service alerts calendar | NYC Train Cal'; },
    homeTitle: 'NYC subway service alerts in your calendar | NYC Train Cal',
    copy: 'Copy link',
    copied: 'Copied',
    copiedStatus: 'Calendar link copied',
    copyFailed: 'Copy failed. Long press the link to copy.',
    now: 'Happening now',
    today: 'Today',
    tomorrow: 'Tomorrow',
    untilFurther: 'until further notice',
    emptyTitle: function (l) { return 'No alerts for the ' + T.lineName(l); },
    emptyNote: 'Subscribe and new ones will show up.',
    errorTitle: 'Could not load service changes',
    errorNote: 'Check your connection and try again.',
    retry: 'Try again',
    showAll: function (n) { return 'Show all ' + n; },
    toDark: 'Switch to dark theme',
    toLight: 'Switch to light theme',
    loading: 'Loading service changes'
  };

  var $ = function (id) { return document.getElementById(id); };
  var root = document.documentElement;
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

  /* Theme */
  function effectiveTheme() {
    return root.dataset.theme || (darkQuery.matches ? 'dark' : 'light');
  }
  function syncTheme() {
    var dark = effectiveTheme() === 'dark';
    root.classList.toggle('is-dark', dark);
    var btn = $('theme-toggle');
    btn.setAttribute('aria-label', dark ? T.toLight : T.toDark);
    var meta = document.querySelectorAll('meta[name="theme-color"]');
    if (root.dataset.theme) {
      var color = dark ? '#0d0d0d' : '#f6f6f3';
      meta.forEach(function (m) { m.setAttribute('content', color); });
    }
  }
  $('theme-toggle').addEventListener('click', function () {
    var next = effectiveTheme() === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch (e) { /* private mode */ }
    syncTheme();
  });
  if (darkQuery.addEventListener) darkQuery.addEventListener('change', syncTheme);
  syncTheme();

  /* Formatting (one place, always New York time) */
  var fmtDayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  var fmtDay = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'long', month: 'short', day: 'numeric' });
  var fmtTime = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
  var fmtWeekdayTime = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', hour: 'numeric', minute: '2-digit' });
  var fmtDateTime = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  function dayKey(d) { return fmtDayKey.format(d); }
  function daysBetween(a, b) {
    return Math.round((Date.parse(dayKey(b)) - Date.parse(dayKey(a))) / 86400000);
  }
  function timeRange(start, end, now) {
    var startStr = start < now ? fmtDateTime.format(start) : fmtTime.format(start);
    if (!end) return startStr + ' ' + T.untilFurther;
    var span = daysBetween(start, end);
    var endStr;
    if (span === 0) endStr = fmtTime.format(end);
    else if (span < 7) endStr = fmtWeekdayTime.format(end);
    else endStr = fmtDateTime.format(end);
    return startStr + ' – ' + endStr;
  }
  function dayLabel(d, now) {
    var diff = daysBetween(now, d);
    if (diff === 0) return T.today;
    if (diff === 1) return T.tomorrow;
    return fmtDay.format(d);
  }

  /* Alert type: "A: Planned - Stops Skipped" -> tag "Planned", title "Stops skipped" */
  function sentenceCase(s) {
    return s.split(' ').map(function (w, i) {
      if (i === 0) return w.charAt(0).toUpperCase() + w.slice(1);
      return /^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w;
    }).join(' ');
  }
  function parseType(a) {
    var raw = (a.alert_type || a.summary || '').replace(/^[A-Z0-9]{1,2}:\s*/, '').trim();
    var tag = null;
    var m = raw.match(/^(Planned)\s*-\s*(.+)$/i);
    if (m) { tag = 'Planned'; raw = m[2]; }
    return { tag: tag, title: sentenceCase(raw || 'Service change') };
  }
  function tone(title) {
    var t = title.toLowerCase();
    if (/suspend|no service|no trains/.test(t)) return 'danger';
    if (/reroute|skip|bypass|delay|detour/.test(t)) return 'warning';
    return 'info';
  }
  function cleanDescription(text) {
    return (text || '').replace(/^Subscribed via \S+\s*/i, '').trim();
  }

  /* DOM helpers */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function svg(paths, cls) {
    var ns = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(ns, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('class', 'icon' + (cls ? ' ' + cls : ''));
    s.innerHTML = paths;
    return s;
  }
  var ICON_CHEV = '<path d="m6 9 6 6 6-6"/>';
  var ICON_ALERT = '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/>';
  var ICON_CAL = '<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>';
  var ICON_RETRY = '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/>';

  /* Alerts */
  var alertsEl = $('alerts');
  var controller = null;
  var current = null;

  function renderSkeleton() {
    alertsEl.setAttribute('aria-busy', 'true');
    var wrap = el('div', 'skeleton');
    wrap.setAttribute('aria-label', T.loading);
    wrap.setAttribute('role', 'img');
    for (var g = 0; g < 2; g++) {
      wrap.appendChild(el('div', 'sk-label'));
      for (var i = 0; i < 2; i++) {
        var row = el('div', 'sk-row');
        row.appendChild(el('div', 'sk-bar'));
        var col = el('div');
        col.appendChild(el('div', 'sk-line w1'));
        col.appendChild(el('div', 'sk-line w2'));
        col.appendChild(el('div', 'sk-line w3'));
        row.appendChild(col);
        wrap.appendChild(row);
      }
    }
    alertsEl.replaceChildren(wrap);
  }

  function renderState(kind, title, note, onRetry) {
    alertsEl.setAttribute('aria-busy', 'false');
    var box = el('div', 'state fade-in state-' + kind);
    var mark = el('span', 'state-mark');
    mark.appendChild(svg(kind === 'error' ? ICON_ALERT : ICON_CAL));
    box.appendChild(mark);
    box.appendChild(el('p', 'state-title', title));
    box.appendChild(el('p', 'note', note));
    if (onRetry) {
      var b = el('button', 'action');
      b.type = 'button';
      b.appendChild(svg(ICON_RETRY));
      b.appendChild(el('span', null, T.retry));
      b.addEventListener('click', onRetry);
      box.appendChild(b);
    }
    alertsEl.replaceChildren(box);
  }

  function alertRow(a, now) {
    var start = new Date(a.start);
    var end = a.end ? new Date(a.end) : null;
    var type = parseType(a);
    var desc = cleanDescription(a.description);
    var details = el('details', 'alert');
    var summary = el('summary');
    summary.appendChild(el('span', 'tone tone-' + tone(type.title)));
    var main = el('div', 'alert-main');
    var head = el('h3', 'alert-type');
    head.appendChild(el('span', null, type.title));
    if (type.tag) head.appendChild(el('span', 'tag', type.tag));
    main.appendChild(head);
    main.appendChild(el('p', 'alert-time', timeRange(start, end, now)));
    var gist = desc.split('\n')[0];
    if (gist) main.appendChild(el('p', 'alert-gist', gist));
    summary.appendChild(main);
    summary.appendChild(svg(ICON_CHEV, 'chev'));
    details.appendChild(summary);
    if (desc) details.appendChild(el('div', 'alert-body', desc));
    return details;
  }

  function renderAlerts(line, list) {
    var now = new Date();
    var items = (Array.isArray(list) ? list : [])
      .filter(function (a) { return a && a.start && !isNaN(Date.parse(a.start)); })
      .filter(function (a) { return !a.end || Date.parse(a.end) > now.getTime(); })
      .sort(function (x, y) { return Date.parse(x.start) - Date.parse(y.start); });

    if (!items.length) {
      renderState('empty', T.emptyTitle(line), T.emptyNote);
      return;
    }

    var wrap = el('div', 'fade-in');
    var groups = [];
    var byKey = {};
    items.forEach(function (a) {
      var start = new Date(a.start);
      var key = start <= now ? 'now' : dayKey(start);
      if (!byKey[key]) {
        byKey[key] = { label: key === 'now' ? T.now : dayLabel(start, now), now: key === 'now', items: [] };
        groups.push(byKey[key]);
      }
      byKey[key].items.push(a);
    });

    var count = 0;
    var hidden = [];
    groups.forEach(function (g) {
      var sec = el('section', 'day');
      sec.appendChild(el('h3', 'day-label' + (g.now ? ' is-now' : ''), g.label));
      g.items.forEach(function (a) { sec.appendChild(alertRow(a, now)); });
      if (count >= INITIAL_ROWS) { sec.hidden = true; hidden.push(sec); }
      count += g.items.length;
      wrap.appendChild(sec);
    });

    if (hidden.length) {
      var more = el('button', 'action more');
      more.type = 'button';
      more.appendChild(el('span', null, T.showAll(items.length)));
      more.addEventListener('click', function () {
        hidden.forEach(function (s) { s.hidden = false; });
        more.remove();
      });
      wrap.appendChild(more);
    }

    alertsEl.setAttribute('aria-busy', 'false');
    alertsEl.replaceChildren(wrap);
  }

  function loadAlerts(line) {
    if (controller) controller.abort();
    controller = window.AbortController ? new AbortController() : null;
    var signal = controller ? controller.signal : undefined;
    renderSkeleton();
    fetch('/api/lines/' + encodeURIComponent(line) + '/alerts.json', { signal: signal, headers: { Accept: 'application/json' } })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (data) {
        if (current !== line) return;
        renderAlerts(line, data);
      })
      .catch(function (err) {
        if (err && err.name === 'AbortError') return;
        if (current !== line) return;
        renderState('error', T.errorTitle, T.errorNote, function () { loadAlerts(line); });
      });
  }

  /* Subscribe */
  var preferApple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
  var copyTimer = null;

  function urlsFor(line) {
    var https = location.origin + '/api/calendars/train/' + line + '.ics';
    var webcal = https.replace(/^https?:/, 'webcal:');
    return {
      https: https,
      webcal: webcal,
      google: 'https://calendar.google.com/calendar/r?cid=' + encodeURIComponent(webcal),
      outlook: 'https://outlook.live.com/calendar/0/addfromweb?url=' + encodeURIComponent(https)
    };
  }

  function renderSubscribe(line) {
    var u = urlsFor(line);
    $('act-google').href = u.google;
    $('act-apple').href = u.webcal;
    $('act-outlook').href = u.outlook;
    var primary = preferApple ? $('act-apple') : $('act-google');
    var other = preferApple ? $('act-google') : $('act-apple');
    primary.classList.add('action-primary');
    other.classList.remove('action-primary');
    if (preferApple) $('actions').insertBefore(primary, $('actions').firstChild);

    resetCopy();

    // Dock mirrors the primary action.
    var dock = $('dock-primary');
    dock.replaceChildren();
    var b = el('span', 'bullet');
    b.dataset.line = line;
    b.textContent = line;
    dock.appendChild(b);
    dock.appendChild(el('span', null, primary.querySelector('span').textContent));
    dock.href = primary.href;
    if (primary.target) { dock.target = primary.target; dock.rel = 'noopener'; } else { dock.removeAttribute('target'); dock.removeAttribute('rel'); }
  }

  function resetCopy() {
    clearTimeout(copyTimer);
    $('act-copy').classList.remove('is-copied');
    $('copy-label').textContent = T.copy;
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = el('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.remove();
      ok ? resolve() : reject(new Error('copy'));
    });
  }

  $('act-copy').addEventListener('click', function () {
    if (!current) return;
    var btn = this;
    copyText(urlsFor(current).https).then(function () {
      btn.classList.add('is-copied');
      $('copy-label').textContent = T.copied;
      $('copy-status').textContent = T.copiedStatus;
      clearTimeout(copyTimer);
      copyTimer = setTimeout(function () { resetCopy(); $('copy-status').textContent = ''; }, 2400);
    }, function () {
      $('copy-status').textContent = T.copyFailed;
      window.prompt(T.copy, urlsFor(current).https);
    });
  });

  /* Dock visibility: phones only, when the subscribe card is off screen. */
  var dockEl = $('dock');
  var dockObserver = null;
  if ('IntersectionObserver' in window) {
    dockObserver = new IntersectionObserver(function (entries) {
      var visible = entries[0].isIntersecting;
      var show = !!current && !visible && entries[0].boundingClientRect.top < 0;
      dockEl.classList.toggle('is-shown', show);
      dockEl.setAttribute('aria-hidden', String(!show));
      $('dock-primary').tabIndex = show ? 0 : -1;
    }, { threshold: 0 });
    dockObserver.observe($('actions'));
  }

  /* Router: the only code that writes history. */
  var bullets = Array.prototype.slice.call(document.querySelectorAll('a.bullet[data-line]'));

  function lineFromPath(path) {
    var m = path.match(/^\/trains\/([^/]+)\/?$/i);
    if (!m) return null;
    var l = decodeURIComponent(m[1]).toUpperCase();
    return LINES.indexOf(l) >= 0 ? l : null;
  }

  function show(line) {
    current = line;
    bullets.forEach(function (b) {
      if (b.dataset.line === line) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    root.classList.toggle('has-line', !!line);
    $('line-view').hidden = !line;
    if (!line) {
      if (controller) controller.abort();
      document.title = T.homeTitle;
      dockEl.classList.remove('is-shown');
      return;
    }
    document.title = T.pageTitle(line);
    var sel = bullets.filter(function (b) { return b.dataset.line === line; })[0];
    var strip = sel && sel.closest('.lines');
    if (strip && strip.scrollWidth > strip.clientWidth) {
      strip.scrollLeft = Math.max(0, sel.offsetLeft - strip.offsetLeft - strip.clientWidth / 2 + sel.offsetWidth / 2);
    }
    var big = $('line-bullet');
    big.dataset.line = line;
    big.textContent = line;
    $('line-title').textContent = T.lineName(line);
    $('line-sub').textContent = T.lineSub;
    renderSubscribe(line);
    loadAlerts(line);
  }

  function scrollToLine(smooth) {
    var target = $('lines');
    target.scrollIntoView({ behavior: smooth && !reduceMotion.matches ? 'smooth' : 'auto', block: 'start' });
  }

  function navigate(href, line) {
    if (location.pathname !== new URL(href, location.href).pathname) history.pushState({ line: line }, '', href);
    show(line);
  }

  function isPlainClick(e) {
    return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
  }

  bullets.forEach(function (b) {
    b.addEventListener('click', function (e) {
      if (!isPlainClick(e)) return;
      e.preventDefault();
      var wasHome = !current;
      navigate(b.href, b.dataset.line);
      if (wasHome && window.innerWidth < 900) scrollToLine(true);
    });
  });

  document.querySelectorAll('[data-home]').forEach(function (a) {
    a.addEventListener('click', function (e) {
      if (!isPlainClick(e)) return;
      e.preventDefault();
      navigate('/', null);
      window.scrollTo(0, 0);
    });
  });

  window.addEventListener('popstate', function () { show(lineFromPath(location.pathname)); });

  var initial = lineFromPath(location.pathname);
  if (initial && location.pathname !== '/trains/' + initial) {
    history.replaceState(null, '', '/trains/' + initial + location.search + location.hash);
  }
  show(initial);
})();
