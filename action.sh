#!/system/bin/sh
MODDIR="/data/adb/modules/DarkniusXOptimizer"
VERSION=$(sed -n 's/^version=//p' "$MODDIR/module.prop" 2>/dev/null | tr -d '\r')
[ -z "$VERSION" ] && VERSION="v1.8-beta"

echo "DarkniusX Optimizer $VERSION"

echo "[1/3] Running Cache Cleaner..."
/system/bin/cleaner 2>/dev/null || true

echo "[2/3] Running RAM Flush (Safe Mode)..."
/system/bin/darknius-flush safe 2>/dev/null || true

echo "[3/3] Running Storage Fstrim..."
/system/bin/darknius-fstrim 2>/dev/null || true

echo "Done. Open WebUI via KernelSU Next manager."
sleep 2
