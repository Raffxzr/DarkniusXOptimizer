#!/system/bin/sh
MODDIR=${0%/*}

(
  until [ "$(getprop sys.boot_completed)" = "1" ]; do
    sleep 5
  done

  mkdir -p /data/adb/darkniusx/run /data/adb/darkniusx/config

  if [ -f "/data/adb/darkniusx/cleaner/start.sh" ]; then
    chmod 0755 /data/adb/darkniusx/cleaner/*
    /data/adb/darkniusx/cleaner/start.sh &
  fi

  if [ -x "/system/bin/darknius-vm" ]; then
    /system/bin/darknius-vm apply-saved >/dev/null 2>&1 &
  fi

  if [ -x "/system/bin/darknius-doze" ]; then
    /system/bin/darknius-doze start >/dev/null 2>&1 &
  fi

  if [ -x "/system/bin/darknius-thermal" ]; then
    /system/bin/darknius-thermal boot >/dev/null 2>&1 &
  fi

  if [ -f "/data/adb/darkniusx/config/lod.conf" ] && [ -x "/system/bin/darknius-lod" ]; then
    target=$(cat /data/adb/darkniusx/config/lod.conf 2>/dev/null)
    level=$(cat /data/adb/darkniusx/config/lod_level 2>/dev/null || echo "4")
    /system/bin/darknius-lod enable "$target" "$level" >/dev/null 2>&1 &
  fi
)&
