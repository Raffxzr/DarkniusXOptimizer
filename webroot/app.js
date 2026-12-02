/* DarkniusX Optimizer WebUI Controller */
(() => {
  'use strict';

  const PERS_STORAGE_KEY = 'darknius_personalization_v1';
  const PERS_DEFAULTS = {
    theme: 'auto',
    engine: 'expressive',
    seed: 'monochrome',
    accentIntensity: 100,
    roundness: 'rounded',
    textScale: 100,
    navCorners: 32,
    navSize: 100,
    navVibrant: false,
    navLabels: 'selected',
    bannerEnabled: true,
    bannerCustomDataUrl: '',
    gradientOpacity: 50,
    frosted: false,
    scrollAnim: true
  };

  let pers = loadPersonalization();

  const state = {
    bridgeReady: false,
    stats: null,
    selectedUser: 'all',
    pkgFilter: 'all',
    searchQuery: '',
    pkgLimit: 80,
    pkgLoading: false,
    pkgLoaded: false,
    pkgError: null,
    pkgs: {
      system: [],
      user: [],
      frozen: new Set(),
      removed: new Set()
    },
    whitelist: new Set(),
    thermal: {
      enabled: false,
      mode: 'static',
      aggressive: false,
      disableHal: false,
      disablePanic: false,
      zoneMode: 'spoof',
      policy: 'stepwise',
      availablePolicies: ['stepwise', 'userspace', 'power_allocator'],
      fastCharge: false,
      fastChargeSupported: false,
      apps: [],
      appConfigs: {},
      badge: 'Stock'
    },
    lod: {
      enabled: false,
      level: '4',
      target: 'all',
      appLevels: {},
      badge: 'Disabled'
    },
    lodUiTargets: ['all'],
    cleaner: {
      limit: '1024000',
      cron: '0 */6 * * *'
    },
    pkgLabels: new Map(),
    failedIcons: new Set(),
    currentTab: 'home',
    subStack: [],
    activeAppPkg: null,
    activeAppIsSys: false,
    lastFocusEl: null,
    toastTimer: null,
    homePollTimer: null,
    statsInFlight: false
  };

  /* Utilities */
  function $(id) {
    return document.getElementById(id);
  }

  function hasKsuBridge() {
    return typeof window.ksu !== 'undefined' && typeof window.ksu.exec === 'function';
  }

  function stripAnsi(str) {
    return String(str || '').replace(/\x1b\[[0-9;]*m/g, '');
  }

  function sanitizeArg(val) {
    return String(val || '').replace(/["`$\\;|&<>\n\r]/g, '');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function nowTime() {
    return new Date().toLocaleTimeString('en-GB', { hour12: false });
  }

  function showToast(msg) {
    const el = $('toast-bar');
    if (!el || !msg) return;
    el.textContent = msg;
    el.hidden = false;
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2600);
  }

  function logConsole(line, busy = false) {
    const pre = $('live-console-output');
    const dot = $('term-dot-live');
    if (dot) dot.classList.toggle('ok', !busy);
    if (!pre) return;
    const clean = stripAnsi(line).trim();
    if (!clean) return;
    pre.textContent += `\n[${nowTime()}] ${clean}`;
    pre.scrollTop = pre.scrollHeight;
  }

  /* KernelSU WebUI shell bridge */
  function runShell(cmd) {
    return new Promise((resolve) => {
      if (!hasKsuBridge()) {
        resolve(null);
        return;
      }
      const cb = 'dx_cb_' + Date.now() + '_' + Math.floor(Math.random() * 100000);
      window[cb] = (_errno, stdout, stderr) => {
        delete window[cb];
        resolve(String(stdout || '') + (stderr ? '\n' + stderr : ''));
      };
      try {
        window.ksu.exec(cmd, '{}', cb);
      } catch (e) {
        delete window[cb];
        resolve('Error: ' + e.message);
      }
    });
  }

  function cleanDeviceName(raw) {
    let txt = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!txt) return 'Android Device';

    const parenMatch = txt.match(/^(.*?)\s*\(([^()]+)\)$/);
    if (parenMatch) {
      const base = parenMatch[1].trim();
      const code = parenMatch[2].trim();
      if (code && base.toLowerCase().includes(code.toLowerCase())) {
        txt = base;
      }
    }

    const parts = txt.split(/\s+/).filter(Boolean);
    if (parts.length >= 2 && parts[0].toLowerCase() === parts[1].toLowerCase()) {
      txt = `${parts[0]} ${parts.slice(2).join(' ')}`.trim();
    }
    return txt || 'Android Device';
  }

  function parseUsageStat(rawStr, pctOverride, fallbackText) {
    const raw = String(rawStr || '').trim();
    if (!raw || /^disabled$/i.test(raw) || /^off$/i.test(raw)) {
      return { text: fallbackText || 'Disabled', pct: 0, disabled: true };
    }
    const pctMatch = raw.match(/\((\d{1,3})%\)/);
    let pct = pctOverride !== undefined && pctOverride !== ''
      ? Number(pctOverride)
      : (pctMatch ? Number(pctMatch[1]) : 0);
    if (!Number.isFinite(pct)) pct = 0;
    pct = Math.max(0, Math.min(100, Math.round(pct)));
    const text = raw.replace(/\s*\(\d{1,3}%\)\s*$/, '').trim() || raw;
    return { text, pct, disabled: false };
  }

  function applyAppIcon(imgEl, monoEl, pkg, label) {
    const wrap = (imgEl && imgEl.parentElement) || (monoEl && monoEl.parentElement) || null;
    if (wrap) wrap.classList.remove('has-icon');
    if (monoEl) {
      monoEl.textContent = pkg === 'all' ? 'ALL' : appInitials(label || pkg);
      monoEl.hidden = false;
    }
    if (!imgEl) return;

    // Never keep hidden or loading="lazy" on WebView app icons, or Chromium skips ksu://icon fetches.
    imgEl.hidden = false;
    imgEl.removeAttribute('loading');
    imgEl.classList.remove('loaded');

    if (!pkg || pkg === 'all' || state.failedIcons.has(pkg)) {
      imgEl.onload = null;
      imgEl.onerror = null;
      imgEl.dataset.pkg = '';
      imgEl.removeAttribute('src');
      return;
    }

    const markLoaded = () => {
      if (imgEl.dataset.pkg !== pkg) return;
      imgEl.classList.add('loaded');
      if (wrap) wrap.classList.add('has-icon');
    };

    const markFailed = () => {
      if (imgEl.dataset.pkg !== pkg) return;
      state.failedIcons.add(pkg);
      imgEl.classList.remove('loaded');
      if (wrap) wrap.classList.remove('has-icon');
    };

    imgEl.dataset.pkg = pkg;
    imgEl.decoding = 'async';
    let triedPmFallback = false;

    const tryPackageManagerIcon = () => {
      if (typeof window.$packageManager === 'undefined' || typeof window.$packageManager.getApplicationIcon !== 'function') {
        return false;
      }
      try {
        const iconData = window.$packageManager.getApplicationIcon(pkg);
        if (iconData && typeof iconData === 'string') {
          imgEl.src = iconData;
          return true;
        }
      } catch (_) {}
      return false;
    };

    imgEl.onload = () => {
      if (imgEl.naturalWidth > 0) markLoaded();
      else imgEl.onerror();
    };

    imgEl.onerror = () => {
      if (imgEl.dataset.pkg !== pkg) return;
      if (!triedPmFallback) {
        triedPmFallback = true;
        if (tryPackageManagerIcon()) return;
      }
      markFailed();
    };

    if (hasKsuBridge()) {
      imgEl.src = `ksu://icon/${encodeURIComponent(pkg)}`;
      if (imgEl.complete && imgEl.naturalWidth > 0) markLoaded();
      return;
    }

    triedPmFallback = true;
    if (tryPackageManagerIcon()) {
      if (imgEl.complete && imgEl.naturalWidth > 0) markLoaded();
      return;
    }
    markFailed();
  }

  async function apiCall(action, params = {}) {
    if (hasKsuBridge()) {
      if (action === 'stats') {
        const [uidOut, mem, zram, temp, kernel, dev, rel, sdk, abi, modVer, modVc, users, cPid, tPid, lod, thermal, vm, doze] = await Promise.all([
          runShell('id -u 2>/dev/null'),
          runShell("awk '/MemTotal/ {t=$2} /MemAvailable/ {a=$2} END {if(t>0) printf \"%d / %d MB (%d%%)\", (t-a)/1024, t/1024, ((t-a)*100)/t}' /proc/meminfo"),
          runShell("awk '/SwapTotal/ {st=$2} /SwapFree/ {sf=$2} END {if(st>0) printf \"%d / %d MB (%d%%)\", (st-sf)/1024, st/1024, ((st-sf)*100)/st; else print \"Disabled\"}' /proc/meminfo"),
          runShell("if [ -f /sys/class/power_supply/battery/temp ]; then awk '{printf \"%.1f°C\", $1/10}' /sys/class/power_supply/battery/temp; else awk '{printf \"%.1f°C\", $1/1000}' /sys/class/thermal/thermal_zone0/temp 2>/dev/null; fi"),
          runShell('uname -r 2>/dev/null'),
          runShell('m=$(getprop ro.product.marketname); [ -z "$m" ] && m="$(getprop ro.product.manufacturer) $(getprop ro.product.model)"; c=$(getprop ro.product.device); [ -n "$c" ] && echo "$m ($c)" || echo "$m"'),
          runShell('getprop ro.build.version.release 2>/dev/null'),
          runShell('getprop ro.build.version.sdk 2>/dev/null'),
          runShell('getprop ro.product.cpu.abi 2>/dev/null'),
          runShell("sed -n 's/^version=//p' /data/adb/modules/DarkniusXOptimizer/module.prop 2>/dev/null | head -n 1"),
          runShell("sed -n 's/^versionCode=//p' /data/adb/modules/DarkniusXOptimizer/module.prop 2>/dev/null | head -n 1"),
          runShell("pm list users 2>/dev/null | grep 'UserInfo{' | sed -E 's/.*UserInfo\\{([0-9]+):([^:]+):.*/\\1:\\2/' | tr '\\n' ',' | sed 's/,$//'"),
          runShell("ps -ef 2>/dev/null | grep -E 'crond -c /data/adb/darkniusx/run' | grep -v grep | awk '{print $2}' | head -n 1"),
          runShell('cat /data/adb/darkniusx/run/thermal.pid 2>/dev/null'),
          runShell('/system/bin/darknius-lod status-badge 2>/dev/null'),
          runShell('/system/bin/darknius-thermal status-badge 2>/dev/null'),
          runShell('/system/bin/darknius-vm status-badge 2>/dev/null'),
          runShell('/system/bin/darknius-doze status-badge 2>/dev/null')
        ]);

        const cleanC = (cPid || '').trim();
        const cleanT = (tPid || '').trim();
        let svc = 'Stopped';
        let pid = '';
        if (cleanC) {
          svc = `Running (PID: ${cleanC})`;
          pid = cleanC;
        } else if (cleanT) {
          svc = `Thermal (PID: ${cleanT})`;
          pid = cleanT;
        }

        const r = (rel || '').trim();
        const s = (sdk || '').trim();
        const memParsed = parseUsageStat(mem, undefined, 'N/A');
        const zramParsed = parseUsageStat(zram, undefined, 'Disabled');
        const uidTrim = (uidOut || '').trim();

        return {
          status: 'ok',
          root_granted: uidTrim === '0' ? '1' : '0',
          mem: memParsed.text,
          mem_pct: String(memParsed.pct),
          zram: zramParsed.text,
          zram_pct: String(zramParsed.pct),
          temp: (temp || '').trim() || 'N/A',
          kernel: (kernel || '').trim() || 'Unknown',
          device: cleanDeviceName(dev),
          android: r ? `Android ${r}${s ? ' (SDK ' + s + ')' : ''}` : 'Android N/A',
          arch: (abi || '').trim() || 'arm64',
          mod_ver: `${(modVer || '').trim() || 'v1.8'} (build ${(modVc || '').trim() || '180'})`,
          users: (users || '').trim() || '0:Owner',
          service: svc,
          pid,
          lod: (lod || '').trim() || 'Disabled',
          thermal: (thermal || '').trim() || 'Stock',
          vm: (vm || '').trim() || 'Balance (60)',
          doze: (doze || '').trim() || 'Disabled'
        };
      }
      if (action === 'lod_status') {
        const out = await runShell('/system/bin/darknius-lod status-json 2>/dev/null');
        try {
          return JSON.parse((out || '').trim());
        } catch (_) {
          return { status: 'ok', enabled: '0', level: '4', target: 'all', apps: '' };
        }
      }
      if (action === 'lod_toggle') {
        const tgt = sanitizeArg(params.target || 'all');
        const lvl = sanitizeArg(params.level || '4');
        const cmd = (params.mode === 'disable' || params.mode === 'off')
          ? `/system/bin/darknius-lod disable "${tgt}"`
          : `/system/bin/darknius-lod enable "${tgt}" "${lvl}"`;
        const out = await runShell(cmd);
        const st = await runShell('/system/bin/darknius-lod status-badge 2>/dev/null');
        return { status: 'ok', output: stripAnsi(out).trim(), lod_status: (st || '').trim() || 'Disabled' };
      }
      if (action === 'thermal_status') {
        const out = await runShell('/system/bin/darknius-thermal status-json 2>/dev/null');
        try {
          return JSON.parse((out || '').trim());
        } catch (_) {
          return { status: 'error', message: 'Failed to parse thermal status' };
        }
      }
      if (action === 'thermal_toggle') {
        const out = await runShell(`/system/bin/darknius-thermal "${sanitizeArg(params.mode || 'enable')}"`);
        const st = await runShell('/system/bin/darknius-thermal status-badge 2>/dev/null');
        return { status: 'ok', output: stripAnsi(out).trim(), thermal_status: (st || '').trim() || 'Stock' };
      }
      if (action === 'thermal_set') {
        const out = await runShell(`/system/bin/darknius-thermal set "${sanitizeArg(params.key)}" "${sanitizeArg(params.val)}"`);
        const st = await runShell('/system/bin/darknius-thermal status-badge 2>/dev/null');
        return { status: 'ok', output: stripAnsi(out).trim(), thermal_status: (st || '').trim() || 'Stock' };
      }
      if (action === 'thermal_app') {
        const op = sanitizeArg(params.op);
        const pkg = sanitizeArg(params.pkg);
        let cmd = `/system/bin/darknius-thermal app-${op} "${pkg}"`;
        if (op === 'config') {
          cmd = `/system/bin/darknius-thermal app-config "${pkg}" "${sanitizeArg(params.agg || '0')}" "${sanitizeArg(params.policy || 'stepwise')}" "${sanitizeArg(params.zone || 'spoof')}" "${sanitizeArg(params.hal || '0')}"`;
        } else if (op === 'clear') {
          cmd = `/system/bin/darknius-thermal app-config-clear "${pkg}"`;
        }
        const out = await runShell(cmd);
        return { status: 'ok', output: stripAnsi(out).trim() };
      }
      if (action === 'flush') {
        const out = await runShell(`/system/bin/darknius-flush "${sanitizeArg(params.mode || 'safe')}"`);
        return { status: 'ok', output: stripAnsi(out).trim() };
      }
      if (action === 'clean') {
        const out = await runShell('/system/bin/cleaner');
        return { status: 'ok', output: stripAnsi(out).trim() };
      }
      if (action === 'service_toggle') {
        const out = await runShell(`/data/adb/darkniusx/cleaner/cleaner.service "${sanitizeArg(params.mode || 'start')}"`);
        return { status: 'ok', output: stripAnsi(out).trim() };
      }
      if (action === 'fstrim') {
        const out = await runShell('/system/bin/darknius-fstrim');
        return { status: 'ok', output: stripAnsi(out).trim() };
      }
      if (action === 'vm_set') {
        const out = await runShell(`/system/bin/darknius-vm "${sanitizeArg(params.profile || 'balance')}"`);
        const st = await runShell('/system/bin/darknius-vm status-badge 2>/dev/null');
        return { status: 'ok', output: stripAnsi(out).trim(), vm_status: (st || '').trim() || 'Balance (60)' };
      }
      if (action === 'doze_toggle') {
        const mode = params.mode === 'start' ? 'start' : 'stop';
        const out = await runShell(`/system/bin/darknius-doze "${mode}"`);
        const st = await runShell('/system/bin/darknius-doze status-badge 2>/dev/null');
        return { status: 'ok', output: stripAnsi(out).trim(), doze_status: (st || '').trim() || 'Disabled' };
      }
      if (action === 'whitelist_get') {
        const wl = await runShell("cat /data/adb/darkniusx/config/whitelist.list 2>/dev/null | grep -v '^[[:space:]]*#' | grep -v '^[[:space:]]*$' | tr '\\n' ',' | sed 's/,$//'");
        return { status: 'ok', whitelist: (wl || '').trim() };
      }
      if (action === 'whitelist_add') {
        const pkg = sanitizeArg(params.pkg).trim();
        await runShell(`mkdir -p /data/adb/darkniusx/config; if [ -n "${pkg}" ] && ! grep -qxF "${pkg}" /data/adb/darkniusx/config/whitelist.list 2>/dev/null; then echo "${pkg}" >> /data/adb/darkniusx/config/whitelist.list; fi`);
        const wl = await runShell("cat /data/adb/darkniusx/config/whitelist.list 2>/dev/null | grep -v '^[[:space:]]*#' | grep -v '^[[:space:]]*$' | tr '\\n' ',' | sed 's/,$//'");
        return { status: 'ok', whitelist: (wl || '').trim(), output: `Added to whitelist: ${pkg}` };
      }
      if (action === 'whitelist_remove') {
        const pkg = sanitizeArg(params.pkg).trim();
        await runShell(`sed -i "\\|^${pkg}$|d" /data/adb/darkniusx/config/whitelist.list 2>/dev/null`);
        const wl = await runShell("cat /data/adb/darkniusx/config/whitelist.list 2>/dev/null | grep -v '^[[:space:]]*#' | grep -v '^[[:space:]]*$' | tr '\\n' ',' | sed 's/,$//'");
        return { status: 'ok', whitelist: (wl || '').trim(), output: `Removed from whitelist: ${pkg}` };
      }
      if (action === 'cleaner_config_get') {
        const limit = await runShell('cat /data/adb/darkniusx/config/cache_limit_kb 2>/dev/null || echo 1024000');
        const cron = await runShell("cat /data/adb/darkniusx/config/cron_schedule 2>/dev/null || echo '0 */6 * * *'");
        return { status: 'ok', limit: (limit || '').trim() || '1024000', cron: (cron || '').trim() || '0 */6 * * *' };
      }
      if (action === 'cleaner_config_set') {
        const limit = sanitizeArg(params.limit || '1024000');
        const interval = sanitizeArg(params.interval || '0 */6 * * *');
        await runShell(`mkdir -p /data/adb/darkniusx/config; echo "${limit}" > /data/adb/darkniusx/config/cache_limit_kb; echo "${interval}" > /data/adb/darkniusx/config/cron_schedule; /data/adb/darkniusx/cleaner/cleaner.service start >/dev/null 2>&1 &`);
        return { status: 'ok', output: 'Auto-cleaner configuration updated.' };
      }
      if (action === 'packages') {
        const u = (!params.user || params.user === 'all') ? '0' : sanitizeArg(params.user);
        const [sys, usr, frz, rem] = await Promise.all([
          runShell(`pm list packages -s --user ${u} 2>/dev/null | cut -d: -f2 | sort | tr '\n' ',' | sed 's/,$//'`),
          runShell(`pm list packages -3 --user ${u} 2>/dev/null | cut -d: -f2 | sort | tr '\n' ',' | sed 's/,$//'`),
          runShell(`pm list packages -d --user ${u} 2>/dev/null | cut -d: -f2 | sort | tr '\n' ',' | sed 's/,$//'`),
          runShell("cat /data/adb/darkniusx/config/debloated_apps.list 2>/dev/null | cut -d'|' -f1 | tr '\\n' ',' | sed 's/,$//'")
        ]);
        return {
          status: 'ok',
          system: (sys || '').trim(),
          user: (usr || '').trim(),
          frozen: (frz || '').trim(),
          removed: (rem || '').trim()
        };
      }
      if (action === 'freeze' || action === 'unfreeze') {
        const out = await runShell(`/system/bin/darknius-freeze ${action} "${sanitizeArg(params.pkg)}" --user "${sanitizeArg(params.user || 'all')}"`);
        return { status: 'ok', output: stripAnsi(out).trim() };
      }
      if (action === 'remove') {
        const flag = params.mode === 'systemless' ? '--systemless' : '';
        const out = await runShell(`/system/bin/darknius-debloat remove "${sanitizeArg(params.pkg)}" --user "${sanitizeArg(params.user || 'all')}" ${flag}`);
        return { status: 'ok', output: stripAnsi(out).trim() };
      }
      if (action === 'restore') {
        const out = await runShell(`/system/bin/darknius-debloat restore "${sanitizeArg(params.pkg)}" --user "${sanitizeArg(params.user || 'all')}"`);
        return { status: 'ok', output: stripAnsi(out).trim() };
      }
      if (action === 'logs') {
        const [c, f, d] = await Promise.all([
          runShell('cat /data/adb/darkniusx/run/cleaner.log 2>/dev/null | tail -n 30'),
          runShell('cat /data/adb/darkniusx/run/flush.log /data/adb/darkniusx/run/fstrim.log /data/adb/darkniusx/run/thermal.log 2>/dev/null | tail -n 35'),
          runShell('cat /data/adb/darkniusx/run/debloat.log /data/adb/darkniusx/run/freeze.log 2>/dev/null | tail -n 30')
        ]);
        return { status: 'ok', cleaner_log: stripAnsi(c), flush_log: stripAnsi(f), apk_log: stripAnsi(d) };
      }
      if (action === 'clear_logs') {
        await runShell('> /data/adb/darkniusx/run/cleaner.log; > /data/adb/darkniusx/run/flush.log; > /data/adb/darkniusx/run/fstrim.log; > /data/adb/darkniusx/run/thermal.log; > /data/adb/darkniusx/run/debloat.log; > /data/adb/darkniusx/run/freeze.log; > /data/adb/darkniusx/run/doze.log 2>/dev/null');
        return { status: 'ok', output: 'All module logs cleared.' };
      }
    }

    return {
      status: 'error',
      offline: true,
      output: 'KernelSU WebUI bridge unavailable. Open inside KernelSU Next / KernelSU app.'
    };
  }

  /* Personalization state and theme sync */
  function loadPersonalization() {
    try {
      const raw = localStorage.getItem(PERS_STORAGE_KEY);
      if (raw) return { ...PERS_DEFAULTS, ...JSON.parse(raw) };
    } catch (_) {}
    return { ...PERS_DEFAULTS };
  }

  function savePersonalization() {
    try {
      localStorage.setItem(PERS_STORAGE_KEY, JSON.stringify(pers));
    } catch (_) {}
  }

  function syncPersonalizationDOM() {
    const root = document.documentElement;
    root.setAttribute('data-theme', pers.theme);
    root.setAttribute('data-engine', pers.engine);
    root.setAttribute('data-seed', pers.seed);
    root.setAttribute('data-roundness', pers.roundness);
    root.setAttribute('data-nav-labels', pers.navLabels);
    if (pers.frosted) root.setAttribute('data-frosted', '1');
    else root.removeAttribute('data-frosted');
    if (pers.navVibrant) root.setAttribute('data-nav-vibrant', '1');
    else root.removeAttribute('data-nav-vibrant');
    if (pers.scrollAnim === false) root.setAttribute('data-motion', '0');
    else root.removeAttribute('data-motion');

    root.style.setProperty('--accent-intensity', pers.accentIntensity + '%');
    root.style.setProperty('--text-scale', (pers.textScale / 100).toFixed(2));
    root.style.setProperty('--nav-radius', pers.navCorners + 'px');
    root.style.setProperty('--nav-scale', (pers.navSize / 100).toFixed(2));
    root.style.setProperty('--banner-gradient', (pers.gradientOpacity / 100).toFixed(2));

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', pers.theme === 'light' ? '#f3f3f6' : pers.theme === 'amoled' ? '#000000' : '#0a0a0b');
    }

    const imgSrc = pers.bannerCustomDataUrl || 'banner.png';
    ['home-banner-img', 'settings-banner-img', 'pers-preview-img'].forEach((id) => {
      const img = $(id);
      if (img && img.getAttribute('src') !== imgSrc) img.src = imgSrc;
    });

    const hero = $('home-hero-banner');
    if (hero) hero.classList.toggle('no-banner', !pers.bannerEnabled);

    // Sync controls inside Personalization screen
    document.querySelectorAll('#pers-engine-seg .seg-opt').forEach((b) => {
      b.classList.toggle('active', b.dataset.engine === pers.engine);
    });
    document.querySelectorAll('#pers-seed-grid .swatch-card').forEach((b) => {
      b.classList.toggle('active', b.dataset.seed === pers.seed);
    });
    document.querySelectorAll('#pers-theme-modes .mode-opt').forEach((b) => {
      b.classList.toggle('active', b.dataset.theme === pers.theme);
    });
    document.querySelectorAll('#pers-roundness .seg-opt').forEach((b) => {
      b.classList.toggle('active', b.dataset.roundness === pers.roundness);
    });
    document.querySelectorAll('#pers-nav-labels .seg-opt').forEach((b) => {
      b.classList.toggle('active', b.dataset.labels === pers.navLabels);
    });

    const accR = $('pers-accent-intensity');
    if (accR) accR.value = pers.accentIntensity;
    if ($('pers-accent-val')) $('pers-accent-val').textContent = `${pers.accentIntensity}%`;

    const txtR = $('pers-text-size');
    if (txtR) txtR.value = pers.textScale;
    if ($('pers-text-val')) $('pers-text-val').textContent = `${pers.textScale}%`;

    const crR = $('pers-nav-corners');
    if (crR) crR.value = pers.navCorners;
    if ($('pers-nav-corners-val')) $('pers-nav-corners-val').textContent = pers.navCorners === 32 ? 'Default' : `${pers.navCorners}px`;

    const szR = $('pers-nav-size');
    if (szR) szR.value = pers.navSize;
    if ($('pers-nav-size-val')) $('pers-nav-size-val').textContent = `${pers.navSize}%`;

    const grR = $('pers-gradient-opacity');
    if (grR) grR.value = pers.gradientOpacity;
    if ($('pers-grad-val')) $('pers-grad-val').textContent = `${pers.gradientOpacity}%`;

    if ($('sw-pers-vibrant')) $('sw-pers-vibrant').checked = !!pers.navVibrant;
    if ($('sw-pers-banner')) $('sw-pers-banner').checked = !!pers.bannerEnabled;
    if ($('sw-pers-frosted')) $('sw-pers-frosted').checked = !!pers.frosted;
    if ($('sw-pers-motion')) $('sw-pers-motion').checked = pers.scrollAnim !== false;
  }

  /* Modal dialogs */
  function openModal({ title, html, actions = [] }) {
    const backdrop = $('app-modal-backdrop');
    if (!backdrop) return;
    state.lastFocusEl = document.activeElement;
    $('modal-title').textContent = title;
    $('modal-body').innerHTML = html;

    const actWrap = $('modal-actions');
    actWrap.innerHTML = '';
    actions.forEach((act) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `pill-btn compact ${act.variant || 'secondary'}`;
      btn.textContent = act.label;
      btn.addEventListener('click', () => {
        if (act.onClick) act.onClick(closeModal);
        else closeModal();
      });
      actWrap.appendChild(btn);
    });

    backdrop.hidden = false;
    const closeBtn = $('btn-modal-close');
    if (closeBtn) closeBtn.focus();
  }

  function closeModal() {
    const backdrop = $('app-modal-backdrop');
    if (!backdrop || backdrop.hidden) return;
    backdrop.hidden = true;
    $('modal-body').innerHTML = '';
    $('modal-actions').innerHTML = '';
    if (state.lastFocusEl && typeof state.lastFocusEl.focus === 'function') {
      state.lastFocusEl.focus();
    }
    state.lastFocusEl = null;
  }

  /* View and sub-page routing */
  const ROOT_TABS = ['home', 'apps', 'tweaks', 'settings'];
  const SUB_IDS = ['sub-appsettings', 'sub-kernel', 'sub-thermal', 'sub-personalization', 'sub-logs'];

  function updateScrollCollapse() {
    const progress = Math.min(1, Math.max(0, (window.scrollY || 0) / 56));
    document.documentElement.style.setProperty('--collapse', progress.toFixed(3));
  }

  function clearViewAnimations() {
    [...ROOT_TABS.map((t) => $(`tab-${t}`)), ...SUB_IDS.map((id) => $(id))].forEach((el) => {
      if (el) el.classList.remove('anim-fwd', 'anim-bwd', 'anim-sub', 'is-entering');
    });
  }

  function animateViewIn(el, animClass) {
    if (!el || pers.scrollAnim === false) return;
    el.classList.remove('anim-fwd', 'anim-bwd', 'anim-sub', 'is-entering');
    void el.offsetWidth;
    if (animClass) el.classList.add(animClass);
    el.classList.add('is-entering');
    // Wait slightly longer than the longest stagger child animation (120ms delay + 320ms duration)
    // because child animationend bubbles up to the view container.
    clearTimeout(el._enterTimer);
    el._enterTimer = setTimeout(() => {
      el.classList.remove('anim-fwd', 'anim-bwd', 'anim-sub', 'is-entering');
    }, 520);
  }

  function syncHomePolling() {
    const active = state.currentTab === 'home'
      && state.subStack.length === 0
      && document.visibilityState !== 'hidden';
    if (active && !state.homePollTimer) {
      state.homePollTimer = setInterval(() => {
        if (state.currentTab === 'home' && state.subStack.length === 0 && document.visibilityState !== 'hidden') {
          loadStats();
        }
      }, 1000);
    } else if (!active && state.homePollTimer) {
      clearInterval(state.homePollTimer);
      state.homePollTimer = null;
    }
  }

  function hideAllViews() {
    clearViewAnimations();
    ROOT_TABS.forEach((t) => {
      const el = $(`tab-${t}`);
      if (el) el.hidden = true;
    });
    SUB_IDS.forEach((id) => {
      const el = $(id);
      if (el) el.hidden = true;
    });
  }

  function switchTab(tabId, skipScroll = false) {
    if (!ROOT_TABS.includes(tabId)) return;
    const prevIdx = ROOT_TABS.indexOf(state.currentTab);
    const nextIdx = ROOT_TABS.indexOf(tabId);
    const comingFromSub = state.subStack.length > 0;
    const animClass = comingFromSub ? 'anim-bwd' : (nextIdx < prevIdx ? 'anim-bwd' : 'anim-fwd');

    state.currentTab = tabId;
    state.subStack = [];
    hideAllViews();

    const target = $(`tab-${tabId}`);
    if (target) {
      target.hidden = false;
      animateViewIn(target, animClass);
    }

    const nav = $('bottom-nav');
    if (nav) nav.hidden = false;
    document.querySelectorAll('#bottom-nav .nav-pill').forEach((p) => {
      const active = p.dataset.tab === tabId;
      p.classList.toggle('active', active);
      p.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    if (!skipScroll) {
      window.scrollTo({ top: 0, behavior: 'auto' });
      updateScrollCollapse();
    }

    syncHomePolling();
    if (tabId === 'home') {
      loadStats();
    } else if (tabId === 'apps' && !state.pkgLoaded && !state.pkgLoading) {
      loadPackages();
    }
  }

  function openSubpage(subId) {
    if (!SUB_IDS.includes(subId)) return;
    if (state.subStack[state.subStack.length - 1] !== subId) {
      state.subStack.push(subId);
    }
    hideAllViews();
    const el = $(subId);
    if (el) {
      el.hidden = false;
      animateViewIn(el, 'anim-sub');
    }
    const nav = $('bottom-nav');
    if (nav) nav.hidden = true;

    window.scrollTo({ top: 0, behavior: 'auto' });
    updateScrollCollapse();
    syncHomePolling();

    if (subId === 'sub-logs') loadLogs();
    if (subId === 'sub-thermal') loadThermalStatus();
    if (subId === 'sub-kernel') {
      loadCleanerConfig();
      refreshVmSelection();
    }
    if (subId === 'sub-personalization') syncPersonalizationDOM();
  }

  function closeSubpage() {
    state.subStack.pop();
    if (state.subStack.length > 0) {
      const prev = state.subStack[state.subStack.length - 1];
      hideAllViews();
      const el = $(prev);
      if (el) {
        el.hidden = false;
        animateViewIn(el, 'anim-bwd');
      }
      $('bottom-nav').hidden = true;
      window.scrollTo({ top: 0, behavior: 'auto' });
      updateScrollCollapse();
      syncHomePolling();
    } else {
      switchTab(state.currentTab);
    }
  }

  /* Package safety and display labels */
  function getPackageSafety(pkg, isSystem) {
    if (!isSystem) return { level: 'safe', label: 'Safe' };

    const criticals = [
      'android', 'com.android.systemui', 'com.android.settings', 'com.android.phone',
      'com.android.server.telecom', 'com.google.android.packageinstaller',
      'com.android.packageinstaller', 'com.android.permissioncontroller',
      'com.google.android.permissioncontroller', 'com.android.keyguard',
      'com.android.providers.telephony', 'com.android.providers.settings'
    ];
    if (criticals.includes(pkg)) return { level: 'critical', label: 'Critical' };

    const cautions = [
      'com.google.android.gms', 'com.android.vending', 'com.google.android.inputmethod.latin',
      'com.android.inputmethod.latin', 'com.android.dialer', 'com.google.android.dialer',
      'com.android.contacts', 'com.google.android.contacts', 'com.android.calculator',
      'com.android.providers.media', 'com.android.providers.downloads', 'com.google.android.webview'
    ];
    if (cautions.includes(pkg)) return { level: 'caution', label: 'Caution' };

    const bloatRegex = /facebook|instagram|tiktok|netflix|spotify|amazon|analytics|telemetry|feedback|gamecenter|browser|weather|music|video|bloat|retail|lens|youtube|chrome|gmail|maps|docs|drive/i;
    if (bloatRegex.test(pkg)) return { level: 'safe', label: 'Safe' };

    return { level: 'caution', label: 'Caution' };
  }

  async function resolveAppLabels(pkgs) {
    const unique = [...new Set((pkgs || []).filter((p) => p && !state.pkgLabels.has(p)))];
    if (!unique.length) return false;

    let resolved = false;
    if (typeof window.ksu !== 'undefined' && typeof window.ksu.getPackagesInfo === 'function') {
      for (let i = 0; i < unique.length; i += 80) {
        const chunk = unique.slice(i, i + 80);
        try {
          const raw = window.ksu.getPackagesInfo(JSON.stringify(chunk));
          const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
          if (Array.isArray(list)) {
            list.forEach((info) => {
              const p = info && info.packageName;
              const lbl = info && info.appLabel ? String(info.appLabel).trim() : '';
              if (p && lbl && lbl !== p) {
                state.pkgLabels.set(p, lbl);
                resolved = true;
              }
            });
          }
        } catch (_) {}
      }
    } else if (typeof window.$packageManager !== 'undefined' && typeof window.$packageManager.getApplicationLabel === 'function') {
      unique.slice(0, 200).forEach((p) => {
        try {
          const lbl = String(window.$packageManager.getApplicationLabel(p) || '').trim();
          if (lbl && lbl !== p) {
            state.pkgLabels.set(p, lbl);
            resolved = true;
          }
        } catch (_) {}
      });
    }
    return resolved;
  }

  function formatAppName(pkg) {
    if (!pkg) return 'Unknown App';
    if (state.pkgLabels.has(pkg)) return state.pkgLabels.get(pkg);

    const aliases = {
      'com.mobile.legends': 'Mobile Legends',
      'com.dts.freefireth': 'Free Fire',
      'com.dts.freefiremax': 'Free Fire MAX',
      'com.tencent.ig': 'PUBG Mobile',
      'com.pubg.imobile': 'BGMI',
      'com.activision.callofduty.shooter': 'Call of Duty Mobile',
      'com.garena.game.codm': 'Call of Duty (Garena)',
      'com.miHoYo.GenshinImpact': 'Genshin Impact',
      'com.HoYoverse.hkrpgoversea': 'Honkai: Star Rail',
      'com.HoYoverse.Nap': 'Zenless Zone Zero',
      'com.miHoYo.bh3global': 'Honkai Impact 3rd',
      'com.miHoYo.bh3oversea': 'Honkai Impact 3rd',
      'com.kurogame.wutheringwaves.global': 'Wuthering Waves',
      'com.kurogame.wutheringwaves.cn': 'Wuthering Waves (CN)',
      'com.proxima.dfm': 'Delta Force',
      'com.garena.game.df': 'Delta Force (Garena)',
      'com.riotgames.league.wildrift': 'League of Legends: Wild Rift',
      'com.levelinfinite.sgameGlobal': 'Honor of Kings',
      'com.roblox.client': 'Roblox',
      'com.mojang.minecraftpe': 'Minecraft',
      'com.supercell.brawlstars': 'Brawl Stars',
      'com.supercell.clashofclans': 'Clash of Clans',
      'com.whatsapp': 'WhatsApp',
      'com.whatsapp.w4b': 'WhatsApp Business',
      'org.telegram.messenger': 'Telegram',
      'com.instagram.android': 'Instagram',
      'com.zhiliaoapp.musically': 'TikTok',
      'com.ss.android.ugc.trill': 'TikTok',
      'com.discord': 'Discord',
      'com.spotify.music': 'Spotify',
      'com.google.android.youtube': 'YouTube',
      'com.android.chrome': 'Google Chrome',
      'com.android.settings': 'Settings',
      'com.google.android.gms': 'Google Play Services',
      'com.android.vending': 'Google Play Store',
      'com.android.systemui': 'System UI'
    };
    if (aliases[pkg]) return aliases[pkg];

    const genericSegments = new Set([
      'global', 'oversea', 'sea', 'id', 'en', 'us', 'eu', 'cn', 'kr', 'jp', 'tw', 'vn', 'th',
      'android', 'mobile', 'app', 'apps', 'client', 'release', 'beta', 'lite', 'pro', 'hd',
      'free', 'game', 'games', 'official', 'play', 'shooter'
    ]);
    const domainPrefixes = new Set(['com', 'org', 'net', 'io', 'co', 'gov', 'edu', 'in', 'me']);
    const parts = String(pkg || '').split('.').filter(Boolean);
    let raw = parts[parts.length - 1] || pkg;
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const seg = parts[i];
      const lower = seg.toLowerCase();
      if (i > 0 && genericSegments.has(lower) && !domainPrefixes.has(parts[i - 1].toLowerCase())) {
        continue;
      }
      raw = seg;
      break;
    }

    return raw
      .replace(/[_-]+/g, ' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function appInitials(name) {
    const words = String(name || 'AP').split(/\s+/).filter(Boolean);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    return words[0].slice(0, 2).toUpperCase();
  }

  /* Telemetry and module loaders */
  function populateUserSelector(usersStr) {
    const sel = $('apps-user-select');
    if (!sel) return;
    const entries = String(usersStr || '0:Owner').split(',').filter(Boolean);
    const current = sel.value || state.selectedUser || 'all';

    sel.innerHTML = `<option value="all">User: All (${entries.map((e) => e.split(':')[0]).join(', ')})</option>`;
    entries.forEach((item) => {
      const [id, name] = item.split(':');
      if (id) {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = `User ${id} (${name || 'Profile'})`;
        sel.appendChild(opt);
      }
    });
    if (!entries.some((e) => e.startsWith('10:'))) {
      const opt10 = document.createElement('option');
      opt10.value = '10';
      opt10.textContent = 'User 10 (Work)';
      sel.appendChild(opt10);
    }
    sel.value = [...sel.options].some((o) => o.value === current) ? current : 'all';
    state.selectedUser = sel.value;
  }

  function refreshVmSelection() {
    const vmText = (state.stats && state.stats.vm) || 'Balance (60)';
    const lower = vmText.toLowerCase();
    let activeMode = 'balance';
    if (lower.includes('gaming')) activeMode = 'gaming';
    else if (lower.includes('multi')) activeMode = 'multitasking';

    document.querySelectorAll('.vm-preset-card').forEach((card) => {
      card.classList.toggle('selected', card.dataset.mode === activeMode);
    });
    if ($('info-arch-vm')) {
      const arch = (state.stats && state.stats.arch) || 'arm64';
      $('info-arch-vm').textContent = `${arch} · ${vmText}`;
    }
    if ($('tweaks-vm-sub')) $('tweaks-vm-sub').textContent = `${vmText} · Fstrim & Auto-Clean`;
  }

  function parseLodTargetList(rawTarget) {
    const cleaned = String(rawTarget || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!cleaned.length || cleaned.includes('all')) return ['all'];
    return [...new Set(cleaned)];
  }

  function refreshLodUI(syncTarget = true) {
    const badge = state.lod.badge || 'Disabled';
    if ($('stat-lod-badge')) {
      $('stat-lod-badge').textContent = badge;
      $('stat-lod-badge').className = 'tonal-pill' + (state.lod.enabled ? ' ok' : '');
    }

    if (syncTarget) {
      state.lodUiTargets = parseLodTargetList(state.lod.target);
    }
    const targets = state.lodUiTargets && state.lodUiTargets.length ? state.lodUiTargets : ['all'];
    const isGlobal = targets.length === 1 && targets[0] === 'all';
    const singleAvatar = $('tweaks-lod-avatar-single');
    const stackAvatar = $('tweaks-lod-avatar-stack');
    const pickerPill = $('tweaks-lod-picker-pill');

    if (isGlobal) {
      if (singleAvatar) singleAvatar.hidden = false;
      if (stackAvatar) {
        stackAvatar.hidden = true;
        stackAvatar.innerHTML = '';
      }
      if ($('tweaks-lod-target-name')) $('tweaks-lod-target-name').textContent = 'All Apps (Global)';
      if ($('tweaks-lod-target-pkg')) $('tweaks-lod-target-pkg').textContent = 'Global SurfaceFlinger / ANGLE rule';
      if (pickerPill) pickerPill.hidden = true;
      applyAppIcon($('tweaks-lod-icon-img'), $('tweaks-lod-monogram'), 'all', 'ALL');
    } else if (targets.length === 1) {
      const pkg = targets[0];
      const displayName = formatAppName(pkg);
      if (singleAvatar) singleAvatar.hidden = false;
      if (stackAvatar) {
        stackAvatar.hidden = true;
        stackAvatar.innerHTML = '';
      }
      if ($('tweaks-lod-target-name')) $('tweaks-lod-target-name').textContent = displayName;
      if ($('tweaks-lod-target-pkg')) $('tweaks-lod-target-pkg').textContent = pkg;
      if (pickerPill) pickerPill.hidden = true;
      applyAppIcon($('tweaks-lod-icon-img'), $('tweaks-lod-monogram'), pkg, displayName);
    } else {
      if (singleAvatar) singleAvatar.hidden = true;
      if (stackAvatar) {
        stackAvatar.hidden = false;
        stackAvatar.innerHTML = '';
        targets.slice(0, 3).forEach((pkg) => {
          const name = formatAppName(pkg);
          const wrap = document.createElement('span');
          wrap.className = 'app-avatar mini';
          wrap.innerHTML = `<img class="app-icon-img" alt="" /><span class="app-mono-text">${escapeHtml(appInitials(name))}</span>`;
          applyAppIcon(wrap.querySelector('.app-icon-img'), wrap.querySelector('.app-mono-text'), pkg, name);
          stackAvatar.appendChild(wrap);
        });
      }
      if ($('tweaks-lod-target-name')) $('tweaks-lod-target-name').textContent = `${targets.length} Apps Selected`;
      if ($('tweaks-lod-target-pkg')) {
        const names = targets.map((p) => formatAppName(p));
        $('tweaks-lod-target-pkg').textContent = names.join(', ');
      }
      if (pickerPill) {
        pickerPill.textContent = `${targets.length} Apps`;
        pickerPill.hidden = false;
      }
    }

    let activeLevel = '0';
    const backendTargets = parseLodTargetList(state.lod.target);
    if (isGlobal) {
      activeLevel = (state.lod.enabled && backendTargets[0] === 'all') ? String(state.lod.level || '4') : '0';
    } else {
      const levelsForTargets = targets.map((pkg) => {
        if (state.lod.appLevels[pkg]) return String(state.lod.appLevels[pkg]);
        if (state.lod.enabled && backendTargets.includes(pkg)) return String(state.lod.level || '4');
        return '0';
      });
      const first = levelsForTargets[0];
      activeLevel = levelsForTargets.every((lvl) => lvl === first) ? first : '';
    }

    document.querySelectorAll('#tweaks-lod-levels .seg-opt').forEach((b) => {
      const isAct = activeLevel !== '' && b.dataset.level === activeLevel;
      b.classList.toggle('active', isAct);
      b.setAttribute('aria-pressed', isAct ? 'true' : 'false');
    });
  }

  async function loadStats() {
    if (state.statsInFlight) return;
    state.statsInFlight = true;
    const ksu = hasKsuBridge();
    const rootChip = $('home-root-chip');

    try {
      const data = await apiCall('stats');
      if (data && data.status === 'ok') {
        state.bridgeReady = true;
        state.stats = data;

        const rootGranted = data.root_granted !== undefined
          ? String(data.root_granted) === '1'
          : ksu;

        const isStopped = String(data.service || '').toLowerCase().includes('stop');
        if ($('home-status-dot')) {
          $('home-status-dot').className = 'status-dot ' + (isStopped ? '' : 'ok');
        }
        if ($('home-service-state')) {
          $('home-service-state').textContent = isStopped ? 'Standby' : 'Running';
        }
        if ($('home-pid-chip')) {
          $('home-pid-chip').textContent = data.pid ? `PID: ${data.pid}` : 'PID: Idle';
        }
        if (rootChip) {
          rootChip.textContent = rootGranted ? 'Root Access: Granted' : 'Root Access: Not Granted';
          rootChip.className = 'status-pill ' + (rootGranted ? 'ok' : 'err');
        }

        const memParsed = parseUsageStat(data.mem, data.mem_pct, 'N/A');
        const zramParsed = parseUsageStat(data.zram, data.zram_pct, 'Disabled');

        if ($('info-kernel')) $('info-kernel').textContent = data.kernel || 'Unknown';
        if ($('info-device')) $('info-device').textContent = cleanDeviceName(data.device);
        if ($('info-android')) $('info-android').textContent = data.android || 'Android N/A';
        if ($('info-modver')) $('info-modver').textContent = data.mod_ver || 'v1.8 (build 180)';
        if ($('info-mem')) $('info-mem').textContent = memParsed.text;
        if ($('info-ram-pct')) $('info-ram-pct').textContent = memParsed.disabled ? 'N/A' : `${memParsed.pct}%`;
        if ($('info-ram-bar')) $('info-ram-bar').style.width = `${memParsed.disabled ? 0 : memParsed.pct}%`;
        if ($('info-zram')) $('info-zram').textContent = zramParsed.text;
        if ($('info-zram-pct')) $('info-zram-pct').textContent = zramParsed.disabled ? 'Off' : `${zramParsed.pct}%`;
        if ($('info-zram-bar')) $('info-zram-bar').style.width = `${zramParsed.disabled ? 0 : zramParsed.pct}%`;
        if ($('info-arch-vm')) $('info-arch-vm').textContent = `${data.arch || 'arm64'} · ${data.vm || 'Balance (60)'}`;
        if ($('info-profiles')) $('info-profiles').textContent = (data.users || '0:Owner').replace(/,/g, ', ');

        if ($('settings-ver-badge')) $('settings-ver-badge').textContent = data.mod_ver || 'v1.8 (180)';
        if ($('settings-bridge-val')) $('settings-bridge-val').textContent = `Raffxzr · KernelSU Next (${rootGranted ? 'Root' : 'Limited'})`;
        if ($('settings-users-val')) $('settings-users-val').textContent = (data.users || '0:Owner').replace(/,/g, ', ');
        if ($('about-version')) $('about-version').textContent = `Version ${data.mod_ver || 'v1.8 (build 180)'}`;

        const thermText = data.thermal || 'Stock';
        const thermOn = /killed|auto|active|spoof/i.test(thermText) && !/stock/i.test(thermText);
        if ($('sw-tweaks-thermal')) $('sw-tweaks-thermal').checked = thermOn;
        if ($('tweaks-thermal-status')) $('tweaks-thermal-status').textContent = `Status: ${thermText}`;

        const dozeText = data.doze || 'Disabled';
        const dozeOn = /run|standby|active/i.test(dozeText) && !/disabl/i.test(dozeText);
        if ($('sw-tweaks-doze')) $('sw-tweaks-doze').checked = dozeOn;
        if ($('tweaks-doze-status')) $('tweaks-doze-status').textContent = `Daemon status: ${dozeText}`;

        if ($('kernel-cleaner-status')) $('kernel-cleaner-status').textContent = `Auto-clean service: ${data.service || 'Stopped'}`;
        if ($('sw-cleaner-daemon')) $('sw-cleaner-daemon').checked = (data.service || '').toLowerCase().includes('running');

        populateUserSelector(data.users || '0:Owner');
        refreshVmSelection();
        if (data.lod) {
          state.lod.badge = data.lod;
          if ($('stat-lod-badge')) {
            $('stat-lod-badge').textContent = data.lod;
            $('stat-lod-badge').className = 'tonal-pill' + (data.lod === 'Disabled' ? '' : ' ok');
          }
        }
      } else {
        state.bridgeReady = false;
        if ($('home-status-dot')) $('home-status-dot').className = 'status-dot err';
        if ($('home-service-state')) $('home-service-state').textContent = 'Bridge Offline';
        if ($('home-pid-chip')) $('home-pid-chip').textContent = 'PID: --';
        if (rootChip) {
          rootChip.textContent = 'Root Access: Not Granted';
          rootChip.className = 'status-pill err';
        }
        if ($('settings-bridge-val')) $('settings-bridge-val').textContent = 'Raffxzr · Bridge Offline';
      }
    } finally {
      state.statsInFlight = false;
    }
  }

  async function loadLodStatus(syncTarget = true) {
    const res = await apiCall('lod_status');
    if (res && res.status === 'ok') {
      state.lod.enabled = String(res.enabled) === '1';
      state.lod.level = String(res.level || '4');
      state.lod.target = (res.target && res.target !== 'null') ? res.target : 'all';
      state.lod.appLevels = {};
      String(res.apps || '').split(',').filter(Boolean).forEach((entry) => {
        const [pkg, lvl] = entry.split(':');
        if (pkg && lvl) state.lod.appLevels[pkg.trim()] = lvl.trim();
      });
      if (!state.lod.badge || state.lod.badge === 'Disabled') {
        const tgts = parseLodTargetList(state.lod.target);
        state.lod.badge = state.lod.enabled
          ? (tgts[0] === 'all' ? `Global +${state.lod.level}` : (tgts.length > 1 ? `${tgts.length} Apps +${state.lod.level}` : `App +${state.lod.level}`))
          : 'Disabled';
      }
      refreshLodUI(syncTarget);
      if (state.activeAppPkg) renderAppSettingsSubpage();
    }
  }

  async function loadThermalStatus() {
    const data = await apiCall('thermal_status');
    if (!data || data.status !== 'ok') return;

    state.thermal.enabled = String(data.enabled) === '1';
    state.thermal.mode = data.mode === 'auto' ? 'auto' : 'static';
    state.thermal.aggressive = String(data.aggressive) === '1';
    state.thermal.disableHal = String(data.disable_hal) === '1';
    state.thermal.disablePanic = String(data.disable_panic) === '1';
    state.thermal.zoneMode = data.zone_mode === 'kill' ? 'kill' : 'spoof';
    state.thermal.availablePolicies = (
      Array.isArray(data.available_policies)
        ? data.available_policies
        : String(data.available_policies || 'stepwise userspace power_allocator').split(/\s+/)
    ).filter(Boolean);
    state.thermal.policy = data.policy || state.thermal.availablePolicies[0];
    state.thermal.fastChargeSupported = String(data.fast_charge_supported) === '1';
    state.thermal.fastCharge = String(data.fast_charge) === '1';
    state.thermal.badge = data.badge || (state.thermal.enabled ? 'Killed' : 'Stock');

    state.thermal.apps = (data.apps || '').split(',').map((s) => s.trim()).filter(Boolean);
    state.thermal.appConfigs = {};
    (data.app_configs || '').split(';').filter(Boolean).forEach((entry) => {
      const [p, agg, pol, zone, hal] = entry.split(':');
      if (p) {
        state.thermal.appConfigs[p] = {
          agg: agg === '1',
          policy: pol || state.thermal.availablePolicies[0],
          zone: zone || 'spoof',
          hal: hal === '1'
        };
      }
    });

    // Update Tweaks summary row
    if ($('sw-tweaks-thermal')) $('sw-tweaks-thermal').checked = state.thermal.enabled || state.thermal.mode === 'auto';
    if ($('tweaks-thermal-status')) $('tweaks-thermal-status').textContent = `Status: ${state.thermal.badge}`;
    if ($('tweaks-thermal-meta')) {
      const zoneLabel = state.thermal.zoneMode === 'kill' ? 'Kill Zones' : 'Spoof 30°C';
      $('tweaks-thermal-meta').textContent = `Mode: ${state.thermal.mode === 'auto' ? 'Auto' : 'Static'} · Zone: ${zoneLabel} · Policy: ${state.thermal.policy}`;
    }

    // Update Sub-thermal page
    if ($('sub-thermal-badge')) $('sub-thermal-badge').textContent = state.thermal.badge;
    if ($('therm-mode-select')) $('therm-mode-select').value = state.thermal.mode;
    if ($('therm-zone-select')) $('therm-zone-select').value = state.thermal.zoneMode;

    const polSel = $('therm-policy-select');
    if (polSel) {
      polSel.innerHTML = '';
      state.thermal.availablePolicies.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p;
        opt.textContent = p;
        polSel.appendChild(opt);
      });
      polSel.value = state.thermal.policy;
    }
    if ($('therm-policy-row')) $('therm-policy-row').hidden = state.thermal.zoneMode === 'kill';
    if ($('therm-agg-switch')) $('therm-agg-switch').checked = state.thermal.aggressive;
    if ($('therm-hal-row')) $('therm-hal-row').hidden = !state.thermal.aggressive;
    if ($('therm-hal-switch')) $('therm-hal-switch').checked = state.thermal.disableHal;
    if ($('therm-panic-switch')) $('therm-panic-switch').checked = state.thermal.disablePanic;
    if ($('therm-charge-row')) $('therm-charge-row').hidden = !state.thermal.fastChargeSupported;
    if ($('therm-charge-switch')) $('therm-charge-switch').checked = state.thermal.fastCharge;

    if ($('sub-thermal-auto-note')) $('sub-thermal-auto-note').hidden = state.thermal.mode !== 'auto';
    if ($('sub-thermal-apps-count')) $('sub-thermal-apps-count').textContent = String(state.thermal.apps.length);

    if (state.activeAppPkg) renderAppSettingsSubpage();
    if (state.pkgLoaded) renderAppList();
  }

  async function loadWhitelist() {
    const res = await apiCall('whitelist_get');
    if (res && res.status === 'ok') {
      const items = String(res.whitelist || '').split(',').map((s) => s.trim()).filter(Boolean);
      state.whitelist = new Set(items);
      if ($('tweaks-flush-sub')) $('tweaks-flush-sub').textContent = `${state.whitelist.size} whitelisted`;
      if (state.activeAppPkg) renderAppSettingsSubpage();
    }
  }

  async function loadCleanerConfig() {
    const res = await apiCall('cleaner_config_get');
    if (res && res.status === 'ok') {
      state.cleaner.limit = String(res.limit || res.limit_kb || '1024000');
      state.cleaner.cron = String(res.cron || '0 */6 * * *');
      if ($('cleaner-limit-select')) $('cleaner-limit-select').value = state.cleaner.limit;
      if ($('cleaner-cron-select')) $('cleaner-cron-select').value = state.cleaner.cron;

      const limMb = Math.round(Number(state.cleaner.limit) / 1024);
      const limStr = limMb >= 1000 ? `${(limMb / 1000).toFixed(limMb % 1000 === 0 ? 0 : 1)} GB` : `${limMb} MB`;
      const intervalMatch = state.cleaner.cron.match(/\*\/(\d+)/);
      const intervalStr = intervalMatch ? `Every ${intervalMatch[1]}h` : 'Every 24h';
      if ($('tweaks-clean-sub')) $('tweaks-clean-sub').textContent = `${limStr} · ${intervalStr}`;
    }
  }

  /* App list and per-app settings */
  async function loadPackages() {
    state.pkgLoading = true;
    state.pkgError = null;
    renderAppList();

    const res = await apiCall('packages', { user: state.selectedUser });
    state.pkgLoading = false;

    if (!res || res.status !== 'ok') {
      state.pkgError = (res && res.output) || 'Unable to load packages from package manager.';
      renderAppList();
      return;
    }

    state.pkgLoaded = true;
    state.pkgs.user = String(res.user || '').split(',').map((s) => s.trim()).filter(Boolean);
    state.pkgs.system = String(res.system || '').split(',').map((s) => s.trim()).filter(Boolean);
    state.pkgs.frozen = new Set(String(res.frozen || '').split(',').map((s) => s.trim()).filter(Boolean));
    state.pkgs.removed = new Set(String(res.removed || '').split(',').map((s) => s.trim()).filter(Boolean));
    state.pkgLimit = 80;
    await resolveAppLabels([...state.pkgs.user, ...state.pkgs.system, ...state.pkgs.removed]);
    renderAppList();
    refreshLodUI(false);
    if (state.activeAppPkg) renderAppSettingsSubpage();
  }

  function renderAppList() {
    const statusBox = $('apps-status-box');
    const statusText = $('apps-status-text');
    const retryBtn = $('btn-apps-retry');
    const listWrap = $('apps-list-stack');
    const moreWrap = $('apps-load-more-wrap');
    if (!listWrap) return;

    if (state.pkgLoading) {
      statusText.textContent = `Scanning installed packages (User: ${state.selectedUser})...`;
      retryBtn.hidden = true;
      statusBox.hidden = false;
      listWrap.innerHTML = '';
      moreWrap.hidden = true;
      return;
    }

    if (state.pkgError) {
      statusText.textContent = state.pkgError;
      retryBtn.hidden = false;
      statusBox.hidden = false;
      listWrap.innerHTML = '';
      moreWrap.hidden = true;
      return;
    }

    const q = state.searchQuery.trim().toLowerCase();
    const userSet = new Set(state.pkgs.user);
    const sysSet = new Set(state.pkgs.system);

    // Combine deduplicated packages
    const seen = new Map();
    state.pkgs.user.forEach((p) => seen.set(p, { pkg: p, isSys: false }));
    state.pkgs.system.forEach((p) => { if (!seen.has(p)) seen.set(p, { pkg: p, isSys: true }); });
    state.pkgs.removed.forEach((p) => { if (!seen.has(p)) seen.set(p, { pkg: p, isSys: !userSet.has(p) && sysSet.has(p) }); });

    const rows = [];
    for (const item of seen.values()) {
      const isFrozen = state.pkgs.frozen.has(item.pkg);
      const isRemoved = state.pkgs.removed.has(item.pkg);
      const isTherm = state.thermal.apps.includes(item.pkg);
      const isLod = !!state.lod.appLevels[item.pkg];

      if (state.pkgFilter === 'user' && item.isSys) continue;
      if (state.pkgFilter === 'system' && !item.isSys) continue;
      if (state.pkgFilter === 'thermal' && !isTherm) continue;
      if (state.pkgFilter === 'lod' && !isLod) continue;
      if (state.pkgFilter === 'frozen' && !isFrozen) continue;
      if (state.pkgFilter === 'removed' && !isRemoved) continue;

      const label = formatAppName(item.pkg);
      if (q && !item.pkg.toLowerCase().includes(q) && !label.toLowerCase().includes(q)) continue;

      rows.push({ ...item, label, isFrozen, isRemoved, isTherm, isLod });
    }

    // Sort configured or user apps nicely, then alphabetically
    rows.sort((a, b) => {
      const aScore = (a.isTherm || a.isLod ? 2 : 0) + (!a.isSys ? 1 : 0);
      const bScore = (b.isTherm || b.isLod ? 2 : 0) + (!b.isSys ? 1 : 0);
      if (aScore !== bScore) return bScore - aScore;
      return a.label.localeCompare(b.label);
    });

    if (rows.length === 0) {
      statusText.textContent = q
        ? `No packages match "${q}".`
        : 'No packages match this filter. Tap + above to manage a custom package ID.';
      retryBtn.hidden = true;
      statusBox.hidden = false;
      listWrap.innerHTML = '';
      moreWrap.hidden = true;
      return;
    }

    statusBox.hidden = true;
    listWrap.innerHTML = '';
    const sliced = rows.slice(0, state.pkgLimit);

    const frag = document.createDocumentFragment();
    sliced.forEach((item) => {
      const safety = getPackageSafety(item.pkg, item.isSys);
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'app-list-item';
      row.setAttribute('role', 'listitem');

      const tagsHtml = [
        `<span class="mini-tag ${safety.level}">${safety.label}</span>`,
        `<span class="mini-tag">${item.isSys ? 'System' : 'User'}</span>`
      ];
      if (item.isTherm) tagsHtml.push('<span class="mini-tag active">Thermal</span>');
      if (item.isLod) tagsHtml.push(`<span class="mini-tag active">LOD +${escapeHtml(state.lod.appLevels[item.pkg])}</span>`);
      if (state.whitelist.has(item.pkg)) tagsHtml.push('<span class="mini-tag">Whitelist</span>');
      if (item.isFrozen) tagsHtml.push('<span class="mini-tag caution">Frozen</span>');
      if (item.isRemoved) tagsHtml.push('<span class="mini-tag removed">Removed</span>');

      row.innerHTML = `
        <span class="app-avatar" aria-hidden="true">
          <img class="app-icon-img" alt="" />
          <span class="app-mono-text">${escapeHtml(appInitials(item.label))}</span>
        </span>
        <span class="row-copy">
          <span class="row-title">${escapeHtml(item.label)}</span>
          <span class="row-sub mono">${escapeHtml(item.pkg)}</span>
          <span class="app-badge-strip">${tagsHtml.join('')}</span>
        </span>
        <svg class="row-chevron" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M9 6l6 6-6 6"/>
        </svg>
      `;
      applyAppIcon(
        row.querySelector('.app-icon-img'),
        row.querySelector('.app-mono-text'),
        item.pkg,
        item.label
      );
      row.addEventListener('click', () => openAppSettings(item.pkg, item.isSys));
      frag.appendChild(row);
    });
    listWrap.appendChild(frag);
    moreWrap.hidden = rows.length <= state.pkgLimit;
  }

  function openAppSettings(pkg, isSystem) {
    state.activeAppPkg = pkg;
    state.activeAppIsSys = !!isSystem;
    renderAppSettingsSubpage();
    openSubpage('sub-appsettings');
  }

  function renderAppSettingsSubpage() {
    const pkg = state.activeAppPkg;
    if (!pkg) return;

    const appName = formatAppName(pkg);
    const safety = getPackageSafety(pkg, state.activeAppIsSys);
    const isThermTarget = state.thermal.apps.includes(pkg);
    const thermOverride = state.thermal.appConfigs[pkg];
    const isWl = state.whitelist.has(pkg);
    const lodLvl = state.lod.appLevels[pkg] || '0';
    const isFrozen = state.pkgs.frozen.has(pkg);
    const isRemoved = state.pkgs.removed.has(pkg);

    applyAppIcon($('appset-icon-img'), $('appset-monogram'), pkg, appName);
    $('appset-name').textContent = appName;
    $('appset-pkg').textContent = pkg;

    const badgeParts = [
      `<span class="tonal-pill ${safety.level === 'safe' ? 'ok' : safety.level === 'caution' ? 'warn' : 'danger'}">${safety.label}</span>`,
      `<span class="tonal-pill">${state.activeAppIsSys ? 'System App' : 'User App'}</span>`
    ];
    if (isRemoved) badgeParts.push('<span class="tonal-pill danger">Debloated</span>');
    $('appset-badges').innerHTML = badgeParts.join('');

    $('sw-appset-thermal').checked = isThermTarget;

    // Populate thermal per-app override form
    const conf = thermOverride || {
      agg: state.thermal.aggressive,
      policy: state.thermal.policy,
      zone: state.thermal.zoneMode,
      hal: state.thermal.disableHal
    };

    $('appset-therm-badge').textContent = thermOverride ? 'Custom' : 'Global';
    $('appset-therm-badge').className = 'tonal-pill' + (thermOverride ? ' active' : '');
    $('appset-therm-rule-sub').textContent = thermOverride
      ? `${conf.zone === 'kill' ? 'Kill Zones' : 'Spoof (' + conf.policy + ')'}${conf.agg ? ' · Aggressive' : ''}`
      : 'Inherit global rules';

    $('appset-therm-zone').value = conf.zone || 'spoof';
    const polSel = $('appset-therm-policy');
    polSel.innerHTML = '';
    state.thermal.availablePolicies.forEach((p) => {
      const o = document.createElement('option');
      o.value = p;
      o.textContent = `Policy: ${p}`;
      polSel.appendChild(o);
    });
    polSel.value = state.thermal.availablePolicies.includes(conf.policy) ? conf.policy : state.thermal.availablePolicies[0];
    polSel.disabled = conf.zone === 'kill';

    $('appset-therm-agg').checked = !!conf.agg;
    $('appset-therm-hal').checked = !!conf.hal;
    $('appset-therm-hal-wrap').hidden = !conf.agg;

    $('sw-appset-whitelist').checked = isWl;

    // Pixel LOD
    $('appset-lod-badge').textContent = lodLvl === '0' ? 'Default' : `Active +${lodLvl}`;
    $('appset-lod-badge').className = 'tonal-pill' + (lodLvl === '0' ? '' : ' ok');
    document.querySelectorAll('#appset-lod-pills .seg-opt').forEach((b) => {
      b.classList.toggle('active', b.dataset.level === String(lodLvl));
    });

    // Lifecycle
    const uLabel = state.selectedUser === 'all' ? 'All Users' : `User ${state.selectedUser}`;
    $('appset-freeze-sub').textContent = `Target profile: ${uLabel}`;
    $('sw-appset-freeze').checked = isFrozen;
    $('sw-appset-freeze').disabled = isRemoved;

    const debloatBtn = $('btn-appset-debloat');
    const debloatMode = $('appset-debloat-mode');
    if (isRemoved) {
      $('appset-debloat-title').textContent = 'Restore Removed APK';
      debloatBtn.textContent = 'Restore';
      debloatBtn.className = 'pill-btn primary compact';
      debloatMode.hidden = true;
    } else {
      $('appset-debloat-title').textContent = 'Debloat / Remove APK';
      debloatBtn.textContent = 'Remove';
      debloatBtn.className = 'pill-btn danger compact';
      debloatMode.hidden = false;
    }
  }

  /* Module log viewer */
  async function loadLogs() {
    const res = await apiCall('logs');
    if (res && res.status === 'ok') {
      $('log-cleaner').textContent = res.cleaner_log || '(empty)';
      $('log-flush').textContent = res.flush_log || '(empty)';
      $('log-apk').textContent = res.apk_log || '(empty)';
    } else {
      const msg = (res && res.output) || 'Failed to read logs.';
      $('log-cleaner').textContent = msg;
      $('log-flush').textContent = msg;
      $('log-apk').textContent = msg;
    }
  }

  /* Action modals (Flush modes, Whitelist, Custom package) */
  function openFlushModesModal() {
    openModal({
      title: 'RAM Flush Modes (Reborn)',
      html: `
        <p>Select memory reclamation mode:</p>
        <div class="segmented-stack">
          <button class="seg-row interactive modal-flush-opt" type="button" data-flush="1">
            <span class="row-copy">
              <span class="row-title">Mode 1 · Safe App Trim</span>
              <span class="row-sub">Trim non-whitelisted background tasks safely</span>
            </span>
          </button>
          <button class="seg-row interactive modal-flush-opt" type="button" data-flush="2">
            <span class="row-copy">
              <span class="row-title">Mode 2 · User Apps + Page Cache</span>
              <span class="row-sub">Drop page cache and reclaim user apps</span>
            </span>
          </button>
          <button class="seg-row interactive modal-flush-opt" type="button" data-flush="3">
            <span class="row-copy">
              <span class="row-title">Mode 3 · Deep VM Drop + Kill</span>
              <span class="row-sub">Aggressive memory reclamation across zones</span>
            </span>
          </button>
          <button class="seg-row interactive modal-flush-opt" type="button" data-flush="5">
            <span class="row-copy">
              <span class="row-title">Mode 5 · Flush + Fstrim + Clean</span>
              <span class="row-sub">Combined safe RAM flush, trim, and cache cleanup</span>
            </span>
          </button>
        </div>
      `,
      actions: [
        {
          label: 'Manage Whitelist',
          variant: 'secondary',
          onClick: () => { closeModal(); openWhitelistModal(); }
        },
        { label: 'Close', variant: 'primary' }
      ]
    });

    document.querySelectorAll('.modal-flush-opt').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.dataset.flush;
        closeModal();
        showToast(`Running RAM Flush mode ${mode}...`);
        logConsole(`$ darknius-flush ${mode}`, true);
        const res = await apiCall('flush', { mode });
        logConsole(res.output || `RAM Flush (${mode}) completed.`, false);
        showToast(res.status === 'ok' ? `RAM Flush ${mode} complete` : (res.output || 'Flush error'));
        loadStats();
      });
    });
  }

  function syncSelectableRow(btn, checked, badgeText = '') {
    btn.classList.toggle('is-checked', checked);
    btn.setAttribute('aria-pressed', checked ? 'true' : 'false');
    const box = btn.querySelector('.lod-check-box');
    if (box) {
      box.innerHTML = checked
        ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>'
        : '';
    }
    const pill = btn.querySelector('.picker-state-pill');
    if (pill) {
      if (badgeText) {
        pill.textContent = badgeText;
        pill.hidden = false;
      } else {
        pill.textContent = '';
        pill.hidden = true;
      }
    }
  }

  function createSelectableAppRow({ pkg, label, sub, checked = false, badgeText = '', onToggle }) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `app-list-item lod-picker-item${checked ? ' is-checked' : ''}`;
    btn.style.margin = '0';
    btn.setAttribute('aria-pressed', checked ? 'true' : 'false');
    btn.innerHTML = `
      <span class="app-avatar" aria-hidden="true">
        <img class="app-icon-img" alt="" />
        <span class="app-mono-text">${escapeHtml(appInitials(label))}</span>
      </span>
      <span class="row-copy">
        <span class="row-title">${escapeHtml(label)}</span>
        <span class="row-sub mono">${escapeHtml(sub)}</span>
      </span>
      <span class="tonal-pill ok picker-state-pill" style="flex:0 0 auto;"${badgeText ? '' : ' hidden'}>${escapeHtml(badgeText)}</span>
      <span class="lod-check-box" aria-hidden="true">
        ${checked ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>' : ''}
      </span>
    `;
    applyAppIcon(
      btn.querySelector('.app-icon-img'),
      btn.querySelector('.app-mono-text'),
      pkg,
      label
    );
    if (onToggle) btn.addEventListener('click', () => onToggle(btn));
    return btn;
  }

  async function openWhitelistModal() {
    await loadWhitelist();
    // Snapshot initial whitelist order so rows do not jump under the user's thumb while toggling.
    const pinnedOnOpen = new Set(state.whitelist);
    const busyPkgs = new Set();
    let scopeFilter = 'all';

    openModal({
      title: 'Flush RAM Whitelist',
      html: `
        <p class="row-sub">Tap apps on your device to keep them alive during RAM Flush (Reborn).</p>
        <label class="sr-only" for="modal-wl-search">Search installed apps or type package ID</label>
        <input id="modal-wl-search" class="expressive-input" type="search" placeholder="Search app name or package ID..." autocomplete="off" />
        <div id="modal-wl-filters" class="segmented-pill-strip" role="group" aria-label="Filter whitelist apps">
          <button class="seg-opt active" type="button" data-wl-scope="all" aria-pressed="true">All</button>
          <button class="seg-opt" type="button" data-wl-scope="user" aria-pressed="false">User Apps</button>
          <button class="seg-opt" type="button" data-wl-scope="protected" aria-pressed="false">Protected</button>
        </div>
        <div class="modal-lod-bar">
          <span id="modal-wl-meta" class="row-sub">0 apps protected</span>
        </div>
        <div id="modal-wl-status" class="row-sub" style="margin-top:4px;" hidden></div>
        <div id="modal-wl-list" class="segmented-stack" style="max-height:270px;overflow-y:auto;margin-top:4px;"></div>
      `,
      actions: [{ label: 'Done', variant: 'primary' }]
    });

    const syncWhitelistChrome = () => {
      const count = state.whitelist.size;
      const meta = $('modal-wl-meta');
      if (meta) {
        meta.textContent = count === 0
          ? 'No apps protected yet'
          : `${count} ${count === 1 ? 'app' : 'apps'} protected`;
      }
      const protTab = document.querySelector('#modal-wl-filters .seg-opt[data-wl-scope="protected"]');
      if (protTab) {
        protTab.textContent = count > 0 ? `Protected (${count})` : 'Protected';
      }
    };

    const togglePackageWhitelist = async (pkg, label, btn) => {
      if (!pkg || busyPkgs.has(pkg)) return;
      const wantAdd = !state.whitelist.has(pkg);
      busyPkgs.add(pkg);
      if (btn) btn.disabled = true;

      const res = await apiCall(wantAdd ? 'whitelist_add' : 'whitelist_remove', { pkg });
      await loadWhitelist();
      busyPkgs.delete(pkg);

      const confirmed = state.whitelist.has(pkg);
      if (btn) {
        btn.disabled = false;
        syncSelectableRow(btn, confirmed, '');
      }
      if (state.activeAppPkg === pkg && $('sw-appset-whitelist')) {
        $('sw-appset-whitelist').checked = confirmed;
      }
      if (state.pkgLoaded && $('apps-list-stack')) {
        renderAppList();
      }
      syncWhitelistChrome();

      if (res && res.status === 'ok') {
        showToast(confirmed ? `Whitelisted ${label}` : `Removed ${label} from whitelist`);
      } else {
        showToast((res && res.output) || 'Unable to update whitelist');
      }

      if (scopeFilter === 'protected' && !confirmed) {
        renderWhitelistRows($('modal-wl-search') ? $('modal-wl-search').value : '');
      }
    };

    const renderWhitelistRows = (queryText = '') => {
      const listEl = $('modal-wl-list');
      const statusEl = $('modal-wl-status');
      if (!listEl) return;

      const q = String(queryText || '').trim().toLowerCase();
      if (statusEl) {
        if (state.pkgLoading) {
          statusEl.textContent = 'Loading installed apps from device...';
          statusEl.hidden = false;
        } else if (state.pkgError) {
          statusEl.textContent = `${state.pkgError} You can still type a package ID above.`;
          statusEl.hidden = false;
        } else {
          statusEl.hidden = true;
        }
      }

      const seen = new Map();
      const addPkg = (pkg, isSys, baseTier) => {
        if (!pkg || seen.has(pkg)) return;
        seen.set(pkg, {
          pkg,
          label: formatAppName(pkg),
          sub: pkg,
          isSys: !!isSys,
          tier: baseTier + (pinnedOnOpen.has(pkg) ? 4 : 0)
        });
      };

      state.whitelist.forEach((p) => addPkg(p, state.pkgs.system.includes(p), 3));
      state.pkgs.user.forEach((p) => addPkg(p, false, 2));
      state.pkgs.system.forEach((p) => addPkg(p, true, 0));

      const items = [];
      for (const entry of seen.values()) {
        if (scopeFilter === 'user' && entry.isSys) continue;
        if (scopeFilter === 'protected' && !state.whitelist.has(entry.pkg)) continue;
        if (q && !entry.label.toLowerCase().includes(q) && !entry.pkg.toLowerCase().includes(q)) continue;
        items.push(entry);
      }

      items.sort((a, b) => {
        if (a.tier !== b.tier) return b.tier - a.tier;
        return a.label.localeCompare(b.label);
      });

      const trimmedQ = String(queryText || '').trim();
      if (trimmedQ && /^[a-zA-Z][a-zA-Z0-9_.]*\.[a-zA-Z0-9_]+$/.test(trimmedQ) && !seen.has(trimmedQ)) {
        items.unshift({
          pkg: trimmedQ,
          label: formatAppName(trimmedQ),
          sub: `${trimmedQ} · Custom Package ID`,
          isSys: false,
          tier: 5
        });
      }

      const slice = items.slice(0, 80);
      listEl.innerHTML = '';

      if (!slice.length) {
        const emptyMsg = scopeFilter === 'protected' && !q
          ? 'No protected apps yet. Switch to All or search to whitelist an app.'
          : 'No matching apps. Type a valid package ID (e.g. com.whatsapp) above to add it.';
        listEl.innerHTML = `<div class="seg-row"><span class="row-sub">${escapeHtml(emptyMsg)}</span></div>`;
        return;
      }

      const frag = document.createDocumentFragment();
      slice.forEach((entry) => {
        const checked = state.whitelist.has(entry.pkg);
        const btn = createSelectableAppRow({
          pkg: entry.pkg,
          label: entry.label,
          sub: entry.sub,
          checked,
          badgeText: '',
          onToggle: (rowBtn) => togglePackageWhitelist(entry.pkg, entry.label, rowBtn)
        });
        frag.appendChild(btn);
      });
      listEl.appendChild(frag);
    };

    document.querySelectorAll('#modal-wl-filters .seg-opt').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        scopeFilter = tabBtn.dataset.wlScope || 'all';
        document.querySelectorAll('#modal-wl-filters .seg-opt').forEach((b) => {
          const active = b === tabBtn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        renderWhitelistRows($('modal-wl-search') ? $('modal-wl-search').value : '');
      });
    });

    const searchInp = $('modal-wl-search');
    if (searchInp) {
      searchInp.addEventListener('input', (e) => renderWhitelistRows(e.target.value));
      searchInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const val = searchInp.value.trim();
          if (val && /^[a-zA-Z][a-zA-Z0-9_.]*\.[a-zA-Z0-9_]+$/.test(val) && !state.whitelist.has(val)) {
            e.preventDefault();
            togglePackageWhitelist(val, formatAppName(val), null).then(() => {
              if ($('modal-wl-list')) renderWhitelistRows(searchInp.value);
            });
          }
        }
      });
      requestAnimationFrame(() => searchInp.focus());
    }

    syncWhitelistChrome();
    renderWhitelistRows('');
    if (!state.pkgLoaded && !state.pkgLoading) {
      loadPackages().then(() => {
        if ($('app-modal-backdrop') && !$('app-modal-backdrop').hidden && $('modal-wl-list')) {
          renderWhitelistRows($('modal-wl-search') ? $('modal-wl-search').value : '');
        }
      });
    }
  }

  function openLodAppPickerModal() {
    const initialTargets = parseLodTargetList(
      (state.lodUiTargets && state.lodUiTargets.length) ? state.lodUiTargets.join(',') : state.lod.target
    );
    const draftSet = new Set(initialTargets.filter((p) => p !== 'all'));

    openModal({
      title: 'Select Pixel LOD Target(s)',
      html: `
        <p class="row-sub">Tap All Apps for global mode, or check multiple apps to apply Pixel LOD together.</p>
        <label class="sr-only" for="modal-lod-search">Search installed apps or type package ID</label>
        <input id="modal-lod-search" class="expressive-input" type="search" placeholder="Search app name or package ID..." autocomplete="off" />
        <button id="modal-lod-global-btn" class="lod-global-btn${draftSet.size === 0 ? ' active' : ''}" type="button">
          <span style="display:flex;align-items:center;gap:10px;min-width:0;">
            <span class="app-avatar sm" aria-hidden="true"><span class="app-mono-text">ALL</span></span>
            <span class="row-copy">
              <span class="row-title">All Apps (Global)</span>
              <span class="row-sub">Apply rule globally across Android</span>
            </span>
          </span>
          <span class="tonal-pill">${draftSet.size === 0 ? 'Active' : 'Switch'}</span>
        </button>
        <div class="modal-lod-bar">
          <span id="modal-lod-sel-meta" class="row-sub">0 apps checked</span>
          <button id="modal-lod-clear-btn" class="pill-btn secondary compact" type="button" hidden>Clear</button>
        </div>
        <div id="modal-lod-status" class="row-sub" style="margin-top:6px;" hidden></div>
        <div id="modal-lod-list" class="segmented-stack" style="max-height:270px;overflow-y:auto;margin-top:8px;"></div>
      `,
      actions: [
        { label: 'Cancel', variant: 'secondary' },
        {
          label: 'Use All Apps',
          variant: 'primary',
          onClick: (close) => {
            state.lodUiTargets = draftSet.size > 0 ? [...draftSet] : ['all'];
            close();
            refreshLodUI(false);
            showToast(
              state.lodUiTargets[0] === 'all'
                ? 'Target: All Apps (Global)'
                : `Selected ${state.lodUiTargets.length} ${state.lodUiTargets.length === 1 ? 'app' : 'apps'}`
            );
          }
        }
      ]
    });

    const getApplyBtn = () => {
      const btns = document.querySelectorAll('#modal-actions .pill-btn');
      return btns[btns.length - 1] || null;
    };

    const syncSelectionChrome = () => {
      const count = draftSet.size;
      const meta = $('modal-lod-sel-meta');
      const clearBtn = $('modal-lod-clear-btn');
      const globalBtn = $('modal-lod-global-btn');
      const applyBtn = getApplyBtn();
      if (meta) {
        meta.textContent = count === 0
          ? 'No specific app checked (Global)'
          : `${count} ${count === 1 ? 'app' : 'apps'} checked`;
      }
      if (clearBtn) clearBtn.hidden = count === 0;
      if (globalBtn) {
        globalBtn.classList.toggle('active', count === 0);
        const pill = globalBtn.querySelector('.tonal-pill');
        if (pill) pill.textContent = count === 0 ? 'Active' : 'Switch';
      }
      if (applyBtn) {
        applyBtn.textContent = count === 0 ? 'Use All Apps' : `Confirm (${count})`;
      }
    };

    const renderPickerRows = (queryText = '') => {
      const listEl = $('modal-lod-list');
      const statusEl = $('modal-lod-status');
      if (!listEl) return;

      const q = String(queryText || '').trim().toLowerCase();
      if (statusEl) {
        if (state.pkgLoading) {
          statusEl.textContent = 'Loading installed apps...';
          statusEl.hidden = false;
        } else if (state.pkgError) {
          statusEl.textContent = state.pkgError;
          statusEl.hidden = false;
        } else {
          statusEl.hidden = true;
        }
      }

      const seen = new Map();
      const addPkg = (pkg, isSys, tierBoost = 0) => {
        if (!pkg || pkg === 'all' || seen.has(pkg)) return;
        seen.set(pkg, {
          pkg,
          label: formatAppName(pkg),
          sub: pkg,
          isSys: !!isSys,
          tier: tierBoost + (draftSet.has(pkg) ? 4 : 0) + (state.lod.appLevels[pkg] ? 2 : 0)
        });
      };

      draftSet.forEach((p) => addPkg(p, false, 3));
      Object.keys(state.lod.appLevels || {}).forEach((p) => addPkg(p, false, 2));
      addPkg('com.dts.freefireth', false, 1);
      addPkg('com.dts.freefiremax', false, 1);
      state.pkgs.user.forEach((p) => addPkg(p, false, 1));
      state.pkgs.system.forEach((p) => addPkg(p, true, 0));

      const items = [];
      for (const entry of seen.values()) {
        if (q && !entry.label.toLowerCase().includes(q) && !entry.pkg.toLowerCase().includes(q)) continue;
        items.push(entry);
      }

      items.sort((a, b) => {
        if (a.tier !== b.tier) return b.tier - a.tier;
        return a.label.localeCompare(b.label);
      });

      const trimmedQ = String(queryText || '').trim();
      if (trimmedQ && /^[a-zA-Z][a-zA-Z0-9_.]*\.[a-zA-Z0-9_]+$/.test(trimmedQ) && !seen.has(trimmedQ)) {
        items.unshift({
          pkg: trimmedQ,
          label: formatAppName(trimmedQ),
          sub: `${trimmedQ} · Custom Package ID`,
          isSys: false,
          tier: 5
        });
      }

      const slice = items.slice(0, 80);
      listEl.innerHTML = '';

      if (!slice.length) {
        listEl.innerHTML = '<div class="seg-row"><span class="row-sub">No matching apps. Type a valid package ID (e.g. com.example.app) to add it.</span></div>';
        return;
      }

      const frag = document.createDocumentFragment();
      slice.forEach((entry) => {
        const checked = draftSet.has(entry.pkg);
        const activeLvl = state.lod.appLevels[entry.pkg] || '';
        const btn = createSelectableAppRow({
          pkg: entry.pkg,
          label: entry.label,
          sub: entry.sub,
          checked,
          badgeText: activeLvl ? `+${activeLvl}` : '',
          onToggle: (rowBtn) => {
            if (draftSet.has(entry.pkg)) draftSet.delete(entry.pkg);
            else draftSet.add(entry.pkg);
            syncSelectableRow(rowBtn, draftSet.has(entry.pkg), activeLvl ? `+${activeLvl}` : '');
            syncSelectionChrome();
          }
        });
        frag.appendChild(btn);
      });
      listEl.appendChild(frag);
    };

    if ($('modal-lod-global-btn')) {
      $('modal-lod-global-btn').addEventListener('click', () => {
        state.lodUiTargets = ['all'];
        closeModal();
        refreshLodUI(false);
        showToast('Target: All Apps (Global)');
      });
    }
    if ($('modal-lod-clear-btn')) {
      $('modal-lod-clear-btn').addEventListener('click', () => {
        draftSet.clear();
        syncSelectionChrome();
        renderPickerRows($('modal-lod-search') ? $('modal-lod-search').value : '');
      });
    }

    const searchInp = $('modal-lod-search');
    if (searchInp) {
      searchInp.addEventListener('input', (e) => renderPickerRows(e.target.value));
      requestAnimationFrame(() => searchInp.focus());
    }

    syncSelectionChrome();
    renderPickerRows('');
    if (!state.pkgLoaded && !state.pkgLoading) {
      loadPackages().then(() => {
        if ($('app-modal-backdrop') && !$('app-modal-backdrop').hidden && $('modal-lod-list')) {
          renderPickerRows($('modal-lod-search') ? $('modal-lod-search').value : '');
        }
      });
    }
  }

  function openCustomPackageModal() {
    openModal({
      title: 'Inspect Package ID',
      html: `
        <p>Enter any package identifier to open per-app Thermal, Pixel LOD, Whitelist, Freeze, or Restore settings.</p>
        <input id="modal-custom-pkg-inp" class="expressive-input mono" type="text" placeholder="e.g. com.dts.freefireth" />
      `,
      actions: [
        { label: 'Cancel', variant: 'secondary' },
        {
          label: 'Open App Settings',
          variant: 'primary',
          onClick: (close) => {
            const val = ($('modal-custom-pkg-inp') && $('modal-custom-pkg-inp').value || '').trim();
            if (!val) {
              showToast('Please enter a valid package ID');
              return;
            }
            close();
            openAppSettings(val, state.pkgs.system.includes(val));
          }
        }
      ]
    });
    setTimeout(() => {
      const inp = $('modal-custom-pkg-inp');
      if (inp) inp.focus();
    }, 30);
  }

  /* Custom banner image reader */
  function readBannerImageFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const dataUrl = ev.target && ev.target.result;
      if (!dataUrl) return;
      const img = new Image();
      img.onload = () => {
        const maxW = 1024;
        const scale = img.width > maxW ? maxW / img.width : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        try {
          pers.bannerCustomDataUrl = canvas.toDataURL('image/jpeg', 0.85);
          pers.bannerEnabled = true;
          savePersonalization();
          syncPersonalizationDOM();
          showToast('Banner artwork updated');
        } catch (_) {
          showToast('Image too large to save locally');
        }
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  }

  function bindEvents() {
    document.querySelectorAll('#bottom-nav .nav-pill').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll('.sub-back-btn').forEach((btn) => {
      btn.addEventListener('click', closeSubpage);
    });

    if ($('btn-modal-close')) $('btn-modal-close').addEventListener('click', closeModal);
    if ($('app-modal-backdrop')) {
      $('app-modal-backdrop').addEventListener('click', (e) => {
        if (e.target === $('app-modal-backdrop')) closeModal();
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if ($('app-modal-backdrop') && !$('app-modal-backdrop').hidden) {
          closeModal();
        } else if (state.subStack.length > 0) {
          closeSubpage();
        }
      }
    });

    if ($('btn-home-logs')) {
      $('btn-home-logs').addEventListener('click', () => openSubpage('sub-logs'));
    }
    $('btn-device-accordion').addEventListener('click', () => {
      const btn = $('btn-device-accordion');
      const collapse = $('device-info-collapse');
      const next = btn.getAttribute('aria-expanded') !== 'true';
      btn.setAttribute('aria-expanded', String(next));
      if (collapse) collapse.classList.toggle('is-collapsed', !next);
    });
    $('home-open-about').addEventListener('click', () => {
      switchTab('settings', true);
      requestAnimationFrame(() => {
        const aboutSec = $('settings-about-section');
        if (aboutSec) {
          aboutSec.scrollIntoView({
            behavior: pers.scrollAnim === false ? 'auto' : 'smooth',
            block: 'start'
          });
        }
        updateScrollCollapse();
      });
    });

    // App list Tab
    $('btn-apps-search-toggle').addEventListener('click', () => {
      const drawer = $('apps-search-wrap');
      const expanded = !drawer.hidden;
      drawer.hidden = expanded;
      $('btn-apps-search-toggle').setAttribute('aria-expanded', String(!expanded));
      if (!expanded) {
        $('apps-search-input').focus();
      } else {
        state.searchQuery = '';
        $('apps-search-input').value = '';
        renderAppList();
      }
    });
    $('apps-search-input').addEventListener('input', (e) => {
      state.searchQuery = e.target.value || '';
      state.pkgLimit = 80;
      renderAppList();
    });
    $('btn-apps-manual').addEventListener('click', openCustomPackageModal);
    $('btn-apps-reload').addEventListener('click', loadPackages);
    $('btn-apps-retry').addEventListener('click', loadPackages);
    $('btn-apps-load-more').addEventListener('click', () => {
      state.pkgLimit += 80;
      renderAppList();
    });
    document.querySelectorAll('#tab-apps .filter-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('#tab-apps .filter-chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        state.pkgFilter = chip.dataset.filter;
        state.pkgLimit = 80;
        renderAppList();
      });
    });
    $('apps-user-select').addEventListener('change', (e) => {
      state.selectedUser = e.target.value;
      loadPackages();
    });

    // Tweaks Tab
    $('btn-tweaks-console').addEventListener('click', () => openSubpage('sub-logs'));
    $('tweaks-open-kernel').addEventListener('click', () => openSubpage('sub-kernel'));
    $('tweaks-open-thermal').addEventListener('click', () => openSubpage('sub-thermal'));

    // Pixel LOD Target & Levels
    if ($('tweaks-lod-picker-btn')) {
      $('tweaks-lod-picker-btn').addEventListener('click', openLodAppPickerModal);
    }
    document.querySelectorAll('#tweaks-lod-levels .seg-opt').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const level = btn.dataset.level;
        const targets = (state.lodUiTargets && state.lodUiTargets.length) ? state.lodUiTargets : ['all'];
        const target = targets.join(',');
        const isOff = level === '0';
        const multiCount = targets[0] === 'all' ? 0 : targets.length;
        showToast(isOff ? 'Disabling Pixel LOD...' : `Applying Pixel LOD +${level}...`);
        logConsole(`$ darknius-lod ${isOff ? 'disable' : 'enable'} ${target} ${isOff ? '' : level}`, true);
        const res = await apiCall('lod_toggle', {
          mode: isOff ? 'disable' : 'enable',
          target,
          level
        });
        logConsole(res.output || 'LOD updated.', false);
        showToast(
          isOff
            ? (multiCount > 1 ? `Pixel LOD disabled for ${multiCount} apps` : 'Pixel LOD disabled')
            : (multiCount > 1 ? `Pixel LOD +${level} applied to ${multiCount} apps` : `Pixel LOD +${level} applied`)
        );
        await Promise.all([loadStats(), loadLodStatus(false)]);
        if (state.pkgLoaded) renderAppList();
      });
    });

    // RAM Flush, Fstrim, Clean, Thermal, Doze on Tweaks
    $('btn-tweaks-flush-safe').addEventListener('click', async () => {
      showToast('Running RAM Flush (Safe)...');
      logConsole('$ darknius-flush safe', true);
      const res = await apiCall('flush', { mode: 'safe' });
      logConsole(res.output || 'RAM Flush complete.', false);
      showToast(res.status === 'ok' ? 'RAM Flush Safe done' : (res.output || 'Flush error'));
      loadStats();
    });
    $('btn-tweaks-flush-modes').addEventListener('click', openFlushModesModal);

    const handleFstrim = async () => {
      showToast('Running storage Fstrim...');
      logConsole('$ darknius-fstrim', true);
      const res = await apiCall('fstrim');
      logConsole(res.output || 'Fstrim complete.', false);
      showToast(res.status === 'ok' ? 'Fstrim completed' : (res.output || 'Fstrim error'));
    };
    $('btn-tweaks-fstrim').addEventListener('click', handleFstrim);
    $('btn-sub-fstrim').addEventListener('click', handleFstrim);

    const handleClean = async () => {
      showToast('Cleaning app caches...');
      logConsole('$ cleaner', true);
      const res = await apiCall('clean');
      logConsole(res.output || 'Cache clean complete.', false);
      showToast(res.status === 'ok' ? 'Cache cleanup finished' : (res.output || 'Clean error'));
      loadStats();
    };
    $('btn-tweaks-clean').addEventListener('click', handleClean);
    $('btn-sub-clean-now').addEventListener('click', handleClean);

    $('sw-tweaks-thermal').addEventListener('change', async (e) => {
      const enable = e.target.checked;
      showToast(enable ? 'Enabling Thermal Killer...' : 'Restoring Stock Thermal...');
      logConsole(`$ darknius-thermal ${enable ? 'enable' : 'disable'}`, true);
      const res = await apiCall('thermal_toggle', { mode: enable ? 'enable' : 'disable' });
      logConsole(res.output || 'Thermal updated.', false);
      await Promise.all([loadStats(), loadThermalStatus()]);
    });

    $('sw-tweaks-doze').addEventListener('change', async (e) => {
      const start = e.target.checked;
      showToast(start ? 'Starting GMS Doze daemon...' : 'Stopping GMS Doze daemon...');
      logConsole(`$ darknius-doze ${start ? 'start' : 'stop'}`, true);
      const res = await apiCall('doze_toggle', { mode: start ? 'start' : 'stop' });
      logConsole(res.output || 'Doze updated.', false);
      await loadStats();
    });

    // Sub-page: Kernel & Storage
    document.querySelectorAll('.vm-preset-card').forEach((card) => {
      card.addEventListener('click', async () => {
        const profile = card.dataset.mode;
        showToast(`Applying Kernel VM: ${profile}...`);
        logConsole(`$ darknius-vm ${profile}`, true);
        const res = await apiCall('vm_set', { profile });
        logConsole(res.output || `VM set to ${profile}`, false);
        await loadStats();
      });
    });

    $('sw-cleaner-daemon').addEventListener('change', async (e) => {
      const mode = e.target.checked ? 'start' : 'stop';
      showToast(`${mode === 'start' ? 'Starting' : 'Stopping'} Auto-Cleaner...`);
      const res = await apiCall('service_toggle', { mode });
      logConsole(res.output || `Cleaner ${mode}`, false);
      await loadStats();
    });

    $('btn-save-cleaner-config').addEventListener('click', async () => {
      const limit = $('cleaner-limit-select').value;
      const interval = $('cleaner-cron-select').value;
      const res = await apiCall('cleaner_config_set', { limit, interval });
      showToast(res.output || 'Scheduler saved');
      await loadCleanerConfig();
      await loadStats();
    });

    // Sub-page: Thermal Engine
    $('btn-sub-therm-enable').addEventListener('click', async () => {
      const res = await apiCall('thermal_toggle', { mode: 'enable' });
      showToast('Thermal Killer enabled');
      logConsole(res.output || 'Thermal enabled', false);
      await Promise.all([loadStats(), loadThermalStatus()]);
    });
    $('btn-sub-therm-disable').addEventListener('click', async () => {
      const res = await apiCall('thermal_toggle', { mode: 'disable' });
      showToast('Stock thermal limits restored');
      logConsole(res.output || 'Thermal restored', false);
      await Promise.all([loadStats(), loadThermalStatus()]);
    });

    const thermSets = [
      ['therm-mode-select', 'MODE', (el) => el.value],
      ['therm-zone-select', 'ZONE_MODE', (el) => el.value],
      ['therm-policy-select', 'ZPOLICY', (el) => el.value],
      ['therm-agg-switch', 'AGGRESSIVE', (el) => (el.checked ? '1' : '0')],
      ['therm-hal-switch', 'DISABLE_HAL', (el) => (el.checked ? '1' : '0')],
      ['therm-panic-switch', 'DISABLE_PANIC', (el) => (el.checked ? '1' : '0')],
      ['therm-charge-switch', 'FAST_CHARGE', (el) => (el.checked ? '1' : '0')]
    ];
    thermSets.forEach(([id, key, getter]) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('change', async () => {
        const val = getter(el);
        await apiCall('thermal_set', { key, val });
        showToast(`Thermal ${key} updated`);
        await Promise.all([loadStats(), loadThermalStatus()]);
      });
    });

    $('btn-thermal-goto-apps').addEventListener('click', () => {
      switchTab('apps');
      document.querySelectorAll('#tab-apps .filter-chip').forEach((c) => {
        c.classList.toggle('active', c.dataset.filter === 'thermal');
      });
      state.pkgFilter = 'thermal';
      if (state.pkgLoaded) renderAppList();
      else loadPackages();
    });

    // Sub-page: App Settings
    $('btn-appset-info').addEventListener('click', () => {
      const pkg = state.activeAppPkg || '';
      const safety = getPackageSafety(pkg, state.activeAppIsSys);
      openModal({
        title: 'Package Safety Classification',
        html: `
          <p><strong>Package:</strong> <span class="mono">${escapeHtml(pkg)}</span></p>
          <p><strong>Safety Tier:</strong> ${safety.label} (${state.activeAppIsSys ? 'System Partition' : 'User Installed'})</p>
          <p>${safety.level === 'critical'
            ? 'Core Android runtime package. Freezing or removing may cause bootloops or UI crashes.'
            : safety.level === 'caution'
              ? 'Important system/service component. Test carefully after disabling.'
              : 'Safe for standard per-app tuning, freezing, or debloating.'}</p>
        `,
        actions: [{ label: 'Close', variant: 'primary' }]
      });
    });

    $('sw-appset-thermal').addEventListener('change', async (e) => {
      const pkg = state.activeAppPkg;
      if (!pkg) return;
      const op = e.target.checked ? 'add' : 'remove';
      await apiCall('thermal_app', { op, pkg });
      showToast(e.target.checked ? `Added ${pkg} to Auto Thermal` : `Removed ${pkg} from Auto Thermal`);
      await Promise.all([loadThermalStatus(), loadStats()]);
    });

    $('appset-therm-zone').addEventListener('change', (e) => {
      $('appset-therm-policy').disabled = e.target.value === 'kill';
    });
    $('appset-therm-agg').addEventListener('change', (e) => {
      $('appset-therm-hal-wrap').hidden = !e.target.checked;
    });
    $('btn-appset-therm-save').addEventListener('click', async () => {
      const pkg = state.activeAppPkg;
      if (!pkg) return;
      if (!state.thermal.apps.includes(pkg)) {
        await apiCall('thermal_app', { op: 'add', pkg });
      }
      await apiCall('thermal_app', {
        op: 'config',
        pkg,
        agg: $('appset-therm-agg').checked ? '1' : '0',
        policy: $('appset-therm-policy').value || 'stepwise',
        zone: $('appset-therm-zone').value || 'spoof',
        hal: $('appset-therm-hal').checked ? '1' : '0'
      });
      showToast('Per-app thermal override saved');
      await loadThermalStatus();
    });
    $('btn-appset-therm-reset').addEventListener('click', async () => {
      const pkg = state.activeAppPkg;
      if (!pkg) return;
      await apiCall('thermal_app', { op: 'clear', pkg });
      showToast('Reset to global thermal rules');
      await loadThermalStatus();
    });

    $('sw-appset-whitelist').addEventListener('change', async (e) => {
      const pkg = state.activeAppPkg;
      if (!pkg) return;
      const action = e.target.checked ? 'whitelist_add' : 'whitelist_remove';
      await apiCall(action, { pkg });
      await loadWhitelist();
      showToast(e.target.checked ? `Whitelisted ${pkg}` : `Un-whitelisted ${pkg}`);
    });

    document.querySelectorAll('#appset-lod-pills .seg-opt').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pkg = state.activeAppPkg;
        if (!pkg) return;
        const level = btn.dataset.level;
        const isOff = level === '0';
        const res = await apiCall('lod_toggle', {
          mode: isOff ? 'disable' : 'enable',
          target: pkg,
          level
        });
        logConsole(res.output || `Pixel LOD (${pkg}): ${isOff ? 'Default' : '+' + level}`, false);
        showToast(isOff ? `LOD cleared for ${pkg}` : `LOD +${level} set for ${pkg}`);
        await Promise.all([loadLodStatus(), loadStats()]);
        if (state.pkgLoaded) renderAppList();
      });
    });

    $('sw-appset-freeze').addEventListener('change', async (e) => {
      const pkg = state.activeAppPkg;
      if (!pkg) return;
      const wantFreeze = e.target.checked;
      const safety = getPackageSafety(pkg, state.activeAppIsSys);

      const execFreeze = async () => {
        const action = wantFreeze ? 'freeze' : 'unfreeze';
        const res = await apiCall(action, { pkg, user: state.selectedUser });
        logConsole(res.output || `${action} ${pkg}`, false);
        showToast(wantFreeze ? `Frozen ${pkg}` : `Unfrozen ${pkg}`);
        await loadPackages();
        renderAppSettingsSubpage();
      };

      if (wantFreeze && safety.level === 'critical') {
        e.target.checked = false;
        openModal({
          title: 'Critical System Package',
          html: `<p><strong class="mono">${escapeHtml(pkg)}</strong> is marked Critical. Freezing it may break system stability or cause a bootloop. Proceed anyway?</p>`,
          actions: [
            { label: 'Cancel', variant: 'secondary' },
            { label: 'Freeze Anyway', variant: 'danger', onClick: (c) => { c(); execFreeze(); } }
          ]
        });
        return;
      }
      await execFreeze();
    });

    $('btn-appset-debloat').addEventListener('click', async () => {
      const pkg = state.activeAppPkg;
      if (!pkg) return;
      const isRemoved = state.pkgs.removed.has(pkg);
      const mode = $('appset-debloat-mode').value || 'systemless';

      if (isRemoved) {
        const res = await apiCall('restore', { pkg, user: state.selectedUser });
        logConsole(res.output || `Restored ${pkg}`, false);
        showToast(`Restored ${pkg}`);
        await loadPackages();
        renderAppSettingsSubpage();
        return;
      }

      const safety = getPackageSafety(pkg, state.activeAppIsSys);
      openModal({
        title: safety.level === 'critical' ? 'Danger: Critical Package' : 'Remove Package?',
        html: `
          <p>Package: <strong class="mono">${escapeHtml(pkg)}</strong></p>
          <p>Method: ${mode === 'systemless' ? 'Systemless .replace + PM Uninstall' : 'PM Uninstall Only'} (User: ${escapeHtml(state.selectedUser)})</p>
          ${safety.level === 'critical' ? '<p class="danger-text">Warning: Removing Critical system packages can prevent Android from booting.</p>' : ''}
        `,
        actions: [
          { label: 'Cancel', variant: 'secondary' },
          {
            label: 'Confirm Remove',
            variant: 'danger',
            onClick: async (close) => {
              close();
              const res = await apiCall('remove', { pkg, user: state.selectedUser, mode });
              logConsole(res.output || `Removed ${pkg}`, false);
              showToast(`Removed ${pkg}`);
              await loadPackages();
              renderAppSettingsSubpage();
            }
          }
        ]
      });
    });

    // Settings Tab
    $('btn-settings-console').addEventListener('click', () => openSubpage('sub-logs'));
    $('settings-open-personalization').addEventListener('click', () => openSubpage('sub-personalization'));
    $('settings-open-logs').addEventListener('click', () => openSubpage('sub-logs'));
    $('btn-settings-clear-logs').addEventListener('click', () => {
      openModal({
        title: 'Clear Module Logs?',
        html: '<p>All log files in <code>/data/adb/darkniusx/run/</code> will be truncated to empty.</p>',
        actions: [
          { label: 'Cancel', variant: 'secondary' },
          {
            label: 'Clear Logs',
            variant: 'danger',
            onClick: async (close) => {
              close();
              const res = await apiCall('clear_logs');
              showToast(res.output || 'Logs cleared');
            }
          }
        ]
      });
    });

    // Sub-page: Personalization
    document.querySelectorAll('#pers-engine-seg .seg-opt').forEach((b) => {
      b.addEventListener('click', () => {
        pers.engine = b.dataset.engine;
        savePersonalization();
        syncPersonalizationDOM();
      });
    });
    document.querySelectorAll('#pers-seed-grid .swatch-card').forEach((b) => {
      b.addEventListener('click', () => {
        pers.seed = b.dataset.seed;
        savePersonalization();
        syncPersonalizationDOM();
      });
    });
    document.querySelectorAll('#pers-theme-modes .mode-opt').forEach((b) => {
      b.addEventListener('click', () => {
        pers.theme = b.dataset.theme;
        savePersonalization();
        syncPersonalizationDOM();
      });
    });
    document.querySelectorAll('#pers-roundness .seg-opt').forEach((b) => {
      b.addEventListener('click', () => {
        pers.roundness = b.dataset.roundness;
        savePersonalization();
        syncPersonalizationDOM();
      });
    });
    document.querySelectorAll('#pers-nav-labels .seg-opt').forEach((b) => {
      b.addEventListener('click', () => {
        pers.navLabels = b.dataset.labels;
        savePersonalization();
        syncPersonalizationDOM();
      });
    });

    $('pers-accent-intensity').addEventListener('input', (e) => {
      pers.accentIntensity = Number(e.target.value);
      savePersonalization();
      syncPersonalizationDOM();
    });
    $('pers-text-size').addEventListener('input', (e) => {
      pers.textScale = Number(e.target.value);
      savePersonalization();
      syncPersonalizationDOM();
    });
    $('pers-nav-corners').addEventListener('input', (e) => {
      pers.navCorners = Number(e.target.value);
      savePersonalization();
      syncPersonalizationDOM();
    });
    $('pers-nav-size').addEventListener('input', (e) => {
      pers.navSize = Number(e.target.value);
      savePersonalization();
      syncPersonalizationDOM();
    });
    $('pers-gradient-opacity').addEventListener('input', (e) => {
      pers.gradientOpacity = Number(e.target.value);
      savePersonalization();
      syncPersonalizationDOM();
    });

    $('sw-pers-vibrant').addEventListener('change', (e) => {
      pers.navVibrant = e.target.checked;
      savePersonalization();
      syncPersonalizationDOM();
    });
    $('sw-pers-banner').addEventListener('change', (e) => {
      pers.bannerEnabled = e.target.checked;
      savePersonalization();
      syncPersonalizationDOM();
    });
    $('sw-pers-frosted').addEventListener('change', (e) => {
      pers.frosted = e.target.checked;
      savePersonalization();
      syncPersonalizationDOM();
    });
    $('sw-pers-motion').addEventListener('change', (e) => {
      pers.scrollAnim = e.target.checked;
      savePersonalization();
      syncPersonalizationDOM();
    });

    $('btn-pers-pick-banner').addEventListener('click', () => $('pers-banner-file').click());
    $('pers-banner-file').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      readBannerImageFile(f);
      e.target.value = '';
    });
    $('btn-pers-default-banner').addEventListener('click', () => {
      pers.bannerCustomDataUrl = '';
      pers.bannerEnabled = true;
      savePersonalization();
      syncPersonalizationDOM();
      showToast('Restored default DarkniusX banner');
    });

    document.querySelectorAll('.reset-icon-btn[data-reset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.dataset.reset;
        if (k in PERS_DEFAULTS) {
          pers[k] = PERS_DEFAULTS[k];
          savePersonalization();
          syncPersonalizationDOM();
          showToast('Reset to default');
        }
      });
    });

    // Sub-page: About
    $('btn-about-license').addEventListener('click', () => {
      openModal({
        title: 'MIT License',
        html: `
          <pre class="terminal-pre" style="max-height:260px;background:var(--surface-2);border-radius:12px;">MIT License

Copyright (c) 2026 Raffxzr

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED.</pre>
        `,
        actions: [{ label: 'Close', variant: 'primary' }]
      });
    });
    $('btn-about-thirdparty').addEventListener('click', () => {
      openModal({
        title: 'Third-Party Modules & Credits',
        html: `
          <div class="segmented-stack">
            <div class="seg-row"><span class="row-copy"><span class="row-title">Licking-Thermal</span><span class="row-sub">fuckyoustan · Thermal throttling killer engine</span></span></div>
            <div class="seg-row"><span class="row-copy"><span class="row-title">Cache Cleaner</span><span class="row-sub">taamarin · Periodic cache cleaner base</span></span></div>
            <div class="seg-row"><span class="row-copy"><span class="row-title">Flush RAM Reborn</span><span class="row-sub">WeAreRavenS (t.me/WeAreRavenS) · Reborn memory flush base</span></span></div>
            <div class="seg-row"><span class="row-copy"><span class="row-title">Extreme GMS Doze</span><span class="row-sub">Skyghost090 · Extreme Doze module base</span></span></div>
            <div class="seg-row"><span class="row-copy"><span class="row-title">Universal GMS Doze</span><span class="row-sub">gloeyisk · GMS Doze XML patchbase</span></span></div>
          </div>
        `,
        actions: [{ label: 'Close', variant: 'primary' }]
      });
    });

    $('btn-refresh-logs').addEventListener('click', async () => {
      showToast('Refreshing logs...');
      await loadLogs();
    });
    $('btn-clear-logs').addEventListener('click', async () => {
      const res = await apiCall('clear_logs');
      showToast(res.output || 'All module logs cleared');
      await loadLogs();
    });
    $('btn-clear-live-term').addEventListener('click', () => {
      $('live-console-output').textContent = `[${nowTime()}] Console cleared.`;
    });
    window.addEventListener('scroll', updateScrollCollapse, { passive: true });
    document.addEventListener('visibilitychange', () => {
      syncHomePolling();
      if (state.currentTab === 'home' && state.subStack.length === 0 && document.visibilityState === 'visible') {
        loadStats();
      }
    });
  }

  function init() {
    syncPersonalizationDOM();
    updateScrollCollapse();
    bindEvents();
    loadStats();
    syncHomePolling();
    loadThermalStatus();
    loadLodStatus();
    loadWhitelist();
    loadCleanerConfig();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
