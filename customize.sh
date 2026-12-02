#!/sbin/sh
SKIPUNZIP=1
ASH_STANDALONE=1

VERSION=$(sed -n 's/^version=//p' "$MODPATH/module.prop" 2>/dev/null | tr -d '\r')
[ -z "$VERSION" ] && VERSION="v1.8-beta"

if [ "$BOOTMODE" != true ]; then
  ui_print "! Install via KernelSU Next, KernelSU, Magisk, or APatch."
  abort "! Recovery installation is not supported."
fi

if [ "$API" -lt 21 ]; then
  abort "! Android 5.0+ (SDK 21+) required."
fi

ui_print ""
ui_print "  DarkniusX Optimizer ${VERSION}"
ui_print "  by Raffxzr"
ui_print ""

ui_print "  [1/4] Extracting module payload..."
unzip -oq "$ZIPFILE" -x 'META-INF/*' '.git/*' -d "$MODPATH"

if [ -d "/data/adb/raffoptimizer" ] && [ ! -d "/data/adb/darkniusx" ]; then
  ui_print "  [->] Migrating legacy RaffOptimizer data..."
  mv /data/adb/raffoptimizer /data/adb/darkniusx 2>/dev/null || cp -af /data/adb/raffoptimizer/. /data/adb/darkniusx/ 2>/dev/null
fi
rm -rf /data/adb/modules/RaffOptimizer /data/adb/modules_update/RaffOptimizer 2>/dev/null

DATA_DIR="/data/adb/darkniusx"
mkdir -p "${DATA_DIR}/cleaner" "${DATA_DIR}/run" "${DATA_DIR}/config"
cp -af "$MODPATH/cleaner/." "${DATA_DIR}/cleaner/"

if [ ! -f "${DATA_DIR}/config/thermal.conf" ]; then
  LEGACY_EN=0
  [ -f "${DATA_DIR}/config/thermal_killer_active" ] && LEGACY_EN=1
  cat > "${DATA_DIR}/config/thermal.conf" <<EOF
ENABLED=${LEGACY_EN}
MODE=static
AGGRESSIVE=0
DISABLE_HAL=0
DISABLE_PANIC=0
ZONE_MODE=spoof
ZPOLICY=
FAST_CHARGE=0
EOF
  rm -f "${DATA_DIR}/config/thermal_killer_active"
fi

if [ ! -s "${DATA_DIR}/config/thermal_apps.list" ]; then
  GAME_REGEX="com\.dts\.freefireth|com\.dts\.freefiremax|com\.mobile\.legends|com\.tencent\.ig|com\.pubg\.imobile|com\.pubg\.krmobile|com\.vng\.pubgmobile|com\.activision\.callofduty\.shooter|com\.garena\.game\.codm|com\.miHoYo\.GenshinImpact|com\.HoYoverse\.Nap|com\.HoYoverse\.hkrpgoversea|com\.kurogame\.wutheringwaves\.global|com\.riotgames\.league\.wildrift|com\.roblox\.client|com\.axlebolt\.standoff2|com\.HoYoverse\.bh3oversea|com\.proxima\.game|com\.proximabeta\.mf\.uamo|com\.levelinfinite\.sgameGlobal"
  pm list packages --user 0 2>/dev/null | cut -d: -f2 | grep -E "^(${GAME_REGEX})$" > "${DATA_DIR}/config/thermal_apps.list" 2>/dev/null || true
fi

ui_print "  [2/4] Setting up native binaries..."
if [ -d "$MODPATH/system/xbin" ]; then
  cp -af "$MODPATH/system/xbin/"* "$MODPATH/system/bin/" 2>/dev/null
  [ ! -d /system/xbin ] && rm -rf "$MODPATH/system/xbin"
fi

ui_print "  [3/4] Patching GMS Doze policies..."
GMS_PAT='allow-(in-power-save|in-data-usage-save|unthrottled-location) package="com\.google\.android\.gms"'
for part in /system /system_ext /product /vendor /odm; do
  for sub in etc/sysconfig etc/permissions; do
    dir="${part}/${sub}"
    [ -d "$dir" ] || continue
    grep -rlE "$GMS_PAT" "$dir" 2>/dev/null | while IFS= read -r f; do
      case "$f" in
        /product/*|/vendor/*|/system_ext/*|/odm/*) dest="$MODPATH/system${f}" ;;
        *) dest="$MODPATH${f}" ;;
      esac
      mkdir -p "$(dirname "$dest")"
      cp -af "$f" "$dest"
      sed -i -E "/${GMS_PAT}/d" "$dest"
    done
  done
done

ui_print "  [4/4] Applying permissions..."
set_perm_recursive "$MODPATH" 0 0 0755 0644
set_perm_recursive "$MODPATH/system/bin" 0 0 0755 0755
[ -d "$MODPATH/system/xbin" ] && set_perm_recursive "$MODPATH/system/xbin" 0 0 0755 0755
set_perm_recursive "$MODPATH/cleaner" 0 0 0755 0755
set_perm_recursive "$DATA_DIR" 0 0 0755 0755
set_perm "$MODPATH/service.sh" 0 0 0755
set_perm "$MODPATH/action.sh" 0 0 0755
set_perm "$MODPATH/uninstall.sh" 0 0 0755

ui_print ""
ui_print "  Done! DarkniusX Optimizer ${VERSION} ready. Reboot to activate."
ui_print ""
