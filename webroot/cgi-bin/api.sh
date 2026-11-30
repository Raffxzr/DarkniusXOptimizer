#!/system/bin/sh
echo "Content-Type: application/json"
echo "Access-Control-Allow-Origin: *"
echo ""

urldecode() {
  printf '%b' "$(printf '%s' "$1" | sed 's/+/ /g;s/%\([0-9a-fA-F][0-9a-fA-F]\)/\\x\1/g')"
}

action=""
param1=""
param2=""
param3=""
val_target=""
val_level=""
val_profile=""
val_limit=""
val_sched=""
val_key=""
val_val=""
val_op=""
val_agg=""
val_pol=""
val_zone=""
val_hal=""

set -f
IFS='&'
for pair in $QUERY_STRING; do
  key=$(printf '%s' "$pair" | cut -d= -f1)
  val=$(urldecode "$(printf '%s' "$pair" | cut -d= -f2-)")
  case "$key" in
    action) action="$val" ;;
    pkg) param1="$val" ;;
    user) param2="$val" ;;
    mode) param3="$val" ;;
    target) val_target="$val" ;;
    level) val_level="$val" ;;
    profile) val_profile="$val" ;;
    limit) val_limit="$val" ;;
    sched|interval) val_sched="$val" ;;
    key) val_key="$val" ;;
    val) val_val="$val" ;;
    op) val_op="$val" ;;
    agg) val_agg="$val" ;;
    policy) val_pol="$val" ;;
    zone) val_zone="$val" ;;
    hal) val_hal="$val" ;;
  esac
done
unset IFS
set +f

DATA_DIR="/data/adb/darkniusx"
[ ! -d "$DATA_DIR" ] && DATA_DIR="/data/adb/raffoptimizer"
RUN_DIR="${DATA_DIR}/run"
CONFIG_DIR="${DATA_DIR}/config"
MODDIR="/data/adb/modules/DarkniusXOptimizer"
[ ! -d "$MODDIR" ] && MODDIR="/data/adb/modules/RaffOptimizer"
mkdir -p "${RUN_DIR}" "${CONFIG_DIR}"

json_escape() {
  sed -e 's/\x1b\[[0-9;]*m//g' \
      -e 's/\\/\\\\/g' \
      -e 's/"/\\"/g' \
      -e ':a;N;$!ba;s/\n/\\n/g' \
      -e 's/\r//g'
}

case "$action" in
  stats)
    is_root="0"
    [ "$(id -u 2>/dev/null)" = "0" ] && is_root="1"

    mem=$(awk '/MemTotal/ {t=$2} /MemAvailable/ {a=$2} END {if(t>0) printf "%d / %d MB (%d%%)", (t-a)/1024, t/1024, ((t-a)*100)/t}' /proc/meminfo 2>/dev/null)
    mem_pct=$(awk '/MemTotal/ {t=$2} /MemAvailable/ {a=$2} END {if(t>0) printf "%d", ((t-a)*100)/t; else print "0"}' /proc/meminfo 2>/dev/null)
    zram=$(awk '/SwapTotal/ {st=$2} /SwapFree/ {sf=$2} END {if(st>0) printf "%d / %d MB (%d%%)", (st-sf)/1024, st/1024, ((st-sf)*100)/st; else print "Disabled"}' /proc/meminfo 2>/dev/null)
    zram_pct=$(awk '/SwapTotal/ {st=$2} /SwapFree/ {sf=$2} END {if(st>0) printf "%d", ((st-sf)*100)/st; else print "0"}' /proc/meminfo 2>/dev/null)

    temp_info="N/A"
    if [ -f /sys/class/power_supply/battery/temp ]; then
      btemp=$(cat /sys/class/power_supply/battery/temp 2>/dev/null)
      temp_info=$(awk -v t="$btemp" 'BEGIN {printf "%.1f°C", t/10}')
    elif [ -f /sys/class/thermal/thermal_zone0/temp ]; then
      ztemp=$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null)
      temp_info=$(awk -v t="$ztemp" 'BEGIN {printf "%.1f°C", t/1000}')
    fi

    kernel=$(uname -r 2>/dev/null | tr -d '\r\n')
    [ -z "$kernel" ] && kernel="Unknown"

    if command -v getprop >/dev/null 2>&1; then
      mkt=$(getprop ro.product.marketname 2>/dev/null | tr -d '\r\n')
      mfg=$(getprop ro.product.manufacturer 2>/dev/null | tr -d '\r\n')
      mdl=$(getprop ro.product.model 2>/dev/null | tr -d '\r\n')
      cod=$(getprop ro.product.device 2>/dev/null | tr -d '\r\n')
      rel=$(getprop ro.build.version.release 2>/dev/null | tr -d '\r\n')
      sdk=$(getprop ro.build.version.sdk 2>/dev/null | tr -d '\r\n')
      abi=$(getprop ro.product.cpu.abi 2>/dev/null | tr -d '\r\n')
    fi

    dev_name=""
    if [ -n "$mkt" ]; then
      dev_name="$mkt"
    elif [ -n "$mdl" ]; then
      low_mdl=$(printf '%s' "$mdl" | tr 'A-Z' 'a-z')
      low_mfg=$(printf '%s' "$mfg" | tr 'A-Z' 'a-z')
      case "$low_mdl" in
        "$low_mfg"*) dev_name="$mdl" ;;
        *) dev_name="${mfg:+$mfg }${mdl}" ;;
      esac
    fi
    if [ -n "$cod" ] && [ -n "$dev_name" ]; then
      low_dev=$(printf '%s' "$dev_name" | tr 'A-Z' 'a-z')
      low_cod=$(printf '%s' "$cod" | tr 'A-Z' 'a-z')
      case "$low_dev" in
        *"$low_cod"*) ;;
        *) dev_name="${dev_name} (${cod})" ;;
      esac
    fi
    [ -z "$dev_name" ] && dev_name=$(uname -n 2>/dev/null || echo "Android Device")
    android_ver="Android ${rel:-N/A}"
    [ -n "$sdk" ] && android_ver="Android ${rel} (SDK ${sdk})"
    arch_info="${abi:-$(uname -m 2>/dev/null || echo arm64)}"

    mod_v=$(sed -n 's/^version=//p' "${MODDIR}/module.prop" 2>/dev/null | tr -d '\r\n' | head -n 1)
    mod_vc=$(sed -n 's/^versionCode=//p' "${MODDIR}/module.prop" 2>/dev/null | tr -d '\r\n' | head -n 1)
    mod_ver="${mod_v:-v1.8-beta} (build ${mod_vc:-179})"

    users=$(pm list users 2>/dev/null | grep "UserInfo{" | sed -E 's/.*UserInfo\{([0-9]+):([^:]+):.*/\1:\2/' | tr '\n' ',' | sed 's/,$//')
    cleaner_pid=$(ps -ef 2>/dev/null | grep -E "crond -c /data/adb/(darkniusx|raffoptimizer)/run" | grep -v grep | awk '{print $2}' | head -n 1)
    therm_pid=$(cat "${RUN_DIR}/thermal.pid" 2>/dev/null | tr -d '\r\n')
    svc_status="Stopped"
    main_pid=""
    if [ -n "$cleaner_pid" ]; then
      svc_status="Running (PID: $cleaner_pid)"
      main_pid="$cleaner_pid"
    elif [ -n "$therm_pid" ]; then
      svc_status="Thermal (PID: $therm_pid)"
      main_pid="$therm_pid"
    fi

    lod_st=$(/system/bin/darknius-lod status-badge 2>/dev/null | tr -d '\r\n')
    [ -z "$lod_st" ] && lod_st="Disabled"
    thermal_st=$(/system/bin/darknius-thermal status-badge 2>/dev/null | tr -d '\r\n')
    [ -z "$thermal_st" ] && thermal_st="Stock"
    vm_st=$(/system/bin/darknius-vm status-badge 2>/dev/null | tr -d '\r\n')
    [ -z "$vm_st" ] && vm_st="Balance (60)"
    doze_st=$(/system/bin/darknius-doze status-badge 2>/dev/null | tr -d '\r\n')
    [ -z "$doze_st" ] && doze_st="Disabled"

    printf '{"status":"ok","root_granted":"%s","mem":"%s","mem_pct":"%s","zram":"%s","zram_pct":"%s","temp":"%s","users":"%s","service":"%s","pid":"%s","kernel":"%s","device":"%s","android":"%s","arch":"%s","mod_ver":"%s","lod":"%s","thermal":"%s","vm":"%s","doze":"%s"}' \
      "$is_root" \
      "$(printf '%s' "$mem" | json_escape)" \
      "${mem_pct:-0}" \
      "$(printf '%s' "$zram" | json_escape)" \
      "${zram_pct:-0}" \
      "$(printf '%s' "$temp_info" | json_escape)" \
      "$(printf '%s' "${users:-0:Owner}" | json_escape)" \
      "$(printf '%s' "$svc_status" | json_escape)" \
      "$(printf '%s' "$main_pid" | json_escape)" \
      "$(printf '%s' "$kernel" | json_escape)" \
      "$(printf '%s' "$dev_name" | json_escape)" \
      "$(printf '%s' "$android_ver" | json_escape)" \
      "$(printf '%s' "$arch_info" | json_escape)" \
      "$(printf '%s' "$mod_ver" | json_escape)" \
      "$(printf '%s' "$lod_st" | json_escape)" \
      "$(printf '%s' "$thermal_st" | json_escape)" \
      "$(printf '%s' "$vm_st" | json_escape)" \
      "$(printf '%s' "$doze_st" | json_escape)"
    ;;
  lod_status)
    out=$(/system/bin/darknius-lod status-json 2>/dev/null)
    if [ -n "$out" ]; then
      printf '%s' "$out"
    else
      printf '{"status":"ok","enabled":"0","level":"4","target":"all","apps":""}'
    fi
    ;;
  lod_toggle)
    tgt=$(printf '%s' "${val_target:-$param1}" | tr -cd 'a-zA-Z0-9._,-')
    [ -z "$tgt" ] && tgt="all"
    if [ "$param3" = "disable" ] || [ "$param3" = "off" ]; then
      out=$(/system/bin/darknius-lod disable "$tgt" 2>&1 | json_escape)
    else
      out=$(/system/bin/darknius-lod "${param3:-enable}" "$tgt" "${val_level:-4}" 2>&1 | json_escape)
    fi
    st=$(/system/bin/darknius-lod status-badge 2>/dev/null | tr -d '\r\n')
    printf '{"status":"ok","output":"%s","lod_status":"%s"}' "$out" "${st:-Disabled}"
    ;;
  thermal_status)
    out=$(/system/bin/darknius-thermal status-json 2>/dev/null)
    if [ -n "$out" ]; then
      printf '%s' "$out"
    else
      printf '{"status":"error","message":"darknius-thermal missing"}'
    fi
    ;;
  thermal_toggle)
    out=$(/system/bin/darknius-thermal "${param3:-enable}" 2>&1 | json_escape)
    st=$(/system/bin/darknius-thermal status-badge 2>/dev/null | tr -d '\r\n')
    printf '{"status":"ok","output":"%s","thermal_status":"%s"}' "$out" "${st:-Stock}"
    ;;
  thermal_set)
    out=$(/system/bin/darknius-thermal set "$val_key" "$val_val" 2>&1 | json_escape)
    st=$(/system/bin/darknius-thermal status-badge 2>/dev/null | tr -d '\r\n')
    printf '{"status":"ok","output":"%s","thermal_status":"%s"}' "$out" "${st:-Stock}"
    ;;
  thermal_app)
    case "$val_op" in
      add) out=$(/system/bin/darknius-thermal app-add "$param1" 2>&1 | json_escape) ;;
      remove) out=$(/system/bin/darknius-thermal app-remove "$param1" 2>&1 | json_escape) ;;
      config) out=$(/system/bin/darknius-thermal app-config "$param1" "${val_agg:-0}" "${val_pol:-stepwise}" "${val_zone:-spoof}" "${val_hal:-0}" 2>&1 | json_escape) ;;
      clear) out=$(/system/bin/darknius-thermal app-config-clear "$param1" 2>&1 | json_escape) ;;
      *) out="Unknown app op" ;;
    esac
    printf '{"status":"ok","output":"%s"}' "$out"
    ;;
  flush)
    out=$(/system/bin/darknius-flush "${param3:-safe}" 2>&1 | json_escape)
    printf '{"status":"ok","output":"%s"}' "$out"
    ;;
  clean)
    out=$(/system/bin/cleaner 2>&1 | json_escape)
    printf '{"status":"ok","output":"%s"}' "$out"
    ;;
  service_toggle)
    svc_script="${DATA_DIR}/cleaner/cleaner.service"
    if [ "$param3" = "stop" ]; then
      out=$($svc_script stop 2>&1 | json_escape)
    else
      out=$($svc_script start 2>&1 | json_escape)
    fi
    printf '{"status":"ok","output":"%s"}' "$out"
    ;;
  fstrim)
    out=$(/system/bin/darknius-fstrim 2>&1 | json_escape)
    printf '{"status":"ok","output":"%s"}' "$out"
    ;;
  vm_set)
    prof="${val_profile:-$param3}"
    out=$(/system/bin/darknius-vm "${prof:-balance}" 2>&1 | json_escape)
    st=$(/system/bin/darknius-vm status-badge 2>/dev/null | tr -d '\r\n')
    printf '{"status":"ok","output":"%s","vm_status":"%s"}' "$out" "${st:-Balance (60)}"
    ;;
  doze_toggle)
    out=$(/system/bin/darknius-doze "${param3:-start}" 2>&1 | json_escape)
    st=$(/system/bin/darknius-doze status-badge 2>/dev/null | tr -d '\r\n')
    printf '{"status":"ok","output":"%s","doze_status":"%s"}' "$out" "${st:-Disabled}"
    ;;
  whitelist_get)
    wl_content=$(cat "${CONFIG_DIR}/whitelist.list" 2>/dev/null | grep -v '^[[:space:]]*#' | grep -v '^[[:space:]]*$' | tr '\n' ',' | sed 's/,$//')
    printf '{"status":"ok","whitelist":"%s"}' "$wl_content"
    ;;
  whitelist_add)
    if [ -n "$param1" ]; then
      touch "${CONFIG_DIR}/whitelist.list"
      grep -qxF "$param1" "${CONFIG_DIR}/whitelist.list" 2>/dev/null || echo "$param1" >> "${CONFIG_DIR}/whitelist.list"
    fi
    wl_content=$(cat "${CONFIG_DIR}/whitelist.list" 2>/dev/null | grep -v '^[[:space:]]*#' | grep -v '^[[:space:]]*$' | tr '\n' ',' | sed 's/,$//')
    printf '{"status":"ok","whitelist":"%s","output":"Added to whitelist: %s"}' "$wl_content" "$param1"
    ;;
  whitelist_remove)
    if [ -n "$param1" ] && [ -f "${CONFIG_DIR}/whitelist.list" ]; then
      sed -i "\|^${param1}$|d" "${CONFIG_DIR}/whitelist.list" 2>/dev/null
    fi
    wl_content=$(cat "${CONFIG_DIR}/whitelist.list" 2>/dev/null | grep -v '^[[:space:]]*#' | grep -v '^[[:space:]]*$' | tr '\n' ',' | sed 's/,$//')
    printf '{"status":"ok","whitelist":"%s","output":"Removed from whitelist: %s"}' "$wl_content" "$param1"
    ;;
  cleaner_config_get)
    lim=$(cat "${CONFIG_DIR}/cache_limit_kb" 2>/dev/null || echo "1024000")
    sch=$(cat "${CONFIG_DIR}/cron_schedule" 2>/dev/null || echo "0 */6 * * *")
    printf '{"status":"ok","limit":"%s","limit_kb":"%s","cron":"%s"}' "$lim" "$lim" "$sch"
    ;;
  cleaner_config_set)
    [ -n "$val_limit" ] && echo "$val_limit" > "${CONFIG_DIR}/cache_limit_kb"
    [ -n "$val_sched" ] && echo "$val_sched" > "${CONFIG_DIR}/cron_schedule"
    "${DATA_DIR}/cleaner/cleaner.service" start >/dev/null 2>&1 &
    printf '{"status":"ok","output":"Auto-cleaner configuration updated."}'
    ;;
  packages)
    u="${param2:-0}"
    [ "$u" = "all" ] && u="0"
    sys_pkgs=$(pm list packages -s --user "$u" 2>/dev/null | cut -d: -f2 | sort | tr '\n' ',' | sed 's/,$//')
    usr_pkgs=$(pm list packages -3 --user "$u" 2>/dev/null | cut -d: -f2 | sort | tr '\n' ',' | sed 's/,$//')
    frz_pkgs=$(pm list packages -d --user "$u" 2>/dev/null | cut -d: -f2 | sort | tr '\n' ',' | sed 's/,$//')
    rem_pkgs=$(cat "${CONFIG_DIR}/debloated_apps.list" 2>/dev/null | cut -d'|' -f1 | tr '\n' ',' | sed 's/,$//')
    printf '{"status":"ok","system":"%s","user":"%s","frozen":"%s","removed":"%s"}' "$sys_pkgs" "$usr_pkgs" "$frz_pkgs" "$rem_pkgs"
    ;;
  freeze)
    out=$(/system/bin/darknius-freeze freeze "$param1" --user "${param2:-all}" 2>&1 | json_escape)
    printf '{"status":"ok","output":"%s"}' "$out"
    ;;
  unfreeze)
    out=$(/system/bin/darknius-freeze unfreeze "$param1" --user "${param2:-all}" 2>&1 | json_escape)
    printf '{"status":"ok","output":"%s"}' "$out"
    ;;
  remove)
    if [ "$param3" = "systemless" ]; then
      out=$(/system/bin/darknius-debloat remove "$param1" --user "${param2:-all}" --systemless 2>&1 | json_escape)
    else
      out=$(/system/bin/darknius-debloat remove "$param1" --user "${param2:-all}" 2>&1 | json_escape)
    fi
    printf '{"status":"ok","output":"%s"}' "$out"
    ;;
  restore)
    out=$(/system/bin/darknius-debloat restore "$param1" --user "${param2:-all}" 2>&1 | json_escape)
    printf '{"status":"ok","output":"%s"}' "$out"
    ;;
  logs)
    c_log=$(cat "${RUN_DIR}/cleaner.log" 2>/dev/null | tail -n 30 | json_escape)
    f_log=$(cat "${RUN_DIR}/flush.log" "${RUN_DIR}/fstrim.log" "${RUN_DIR}/thermal.log" 2>/dev/null | tail -n 35 | json_escape)
    d_log=$(cat "${RUN_DIR}/debloat.log" "${RUN_DIR}/freeze.log" 2>/dev/null | tail -n 30 | json_escape)
    printf '{"status":"ok","cleaner_log":"%s","flush_log":"%s","apk_log":"%s"}' "$c_log" "$f_log" "$d_log"
    ;;
  clear_logs)
    > "${RUN_DIR}/cleaner.log" 2>/dev/null
    > "${RUN_DIR}/flush.log" 2>/dev/null
    > "${RUN_DIR}/fstrim.log" 2>/dev/null
    > "${RUN_DIR}/thermal.log" 2>/dev/null
    > "${RUN_DIR}/debloat.log" 2>/dev/null
    > "${RUN_DIR}/freeze.log" 2>/dev/null
    > "${RUN_DIR}/doze.log" 2>/dev/null
    printf '{"status":"ok","output":"All module logs cleared."}'
    ;;
  *)
    printf '{"status":"error","message":"Unknown action"}'
    ;;
esac
