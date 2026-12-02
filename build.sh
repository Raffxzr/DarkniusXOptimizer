#!/usr/bin/env bash
# DarkniusX Optimizer build script
# Usage: ./build.sh (outputs dist/DarkniusXOptimizer-<version>.zip)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="${BUILD_DIR:-${ROOT_DIR}/build}"
DIST_DIR="${DIST_DIR:-${ROOT_DIR}/dist}"
STAGE_DIR="${BUILD_DIR}/module"

# Read and validate module metadata
prop() {
  sed -n "s/^$1=//p" "${ROOT_DIR}/module.prop" | tr -d '\r' | head -n 1
}

MODULE_ID="$(prop id)"
VERSION="$(prop version)"
VERSION_CODE="$(prop versionCode)"

if [ -z "${MODULE_ID}" ] || [ -z "${VERSION}" ] || [ -z "${VERSION_CODE}" ]; then
  echo "error: module.prop must define id, version and versionCode" >&2
  exit 1
fi

if ! [[ "${VERSION_CODE}" =~ ^[0-9]+$ ]]; then
  echo "error: versionCode must be an integer (got '${VERSION_CODE}')" >&2
  exit 1
fi

if ! command -v zip >/dev/null 2>&1; then
  echo "error: 'zip' is required to build the module" >&2
  exit 1
fi

ZIP_NAME="${MODULE_ID}-${VERSION}.zip"
OUTPUT="${DIST_DIR}/${ZIP_NAME}"

# Keep shell script line endings as LF inside packaged artifacts.
if grep -rIl $'\r' "${ROOT_DIR}/scripts" "${ROOT_DIR}/cleaner" \
    "${ROOT_DIR}"/*.sh >/dev/null 2>&1; then
  echo "error: CRLF line endings found in shell scripts; convert them to LF" >&2
  exit 1
fi

rm -rf "${STAGE_DIR}" "${OUTPUT}"
mkdir -p "${STAGE_DIR}" "${DIST_DIR}"

echo "==> Building ${MODULE_ID} ${VERSION} (versionCode ${VERSION_CODE})"

install -m 0644 "${ROOT_DIR}/module.prop" "${STAGE_DIR}/module.prop"
install -m 0644 "${ROOT_DIR}/system.prop" "${STAGE_DIR}/system.prop"
install -m 0644 "${ROOT_DIR}/LICENSE" "${STAGE_DIR}/LICENSE"
install -m 0644 "${ROOT_DIR}/DarkniusX Module.png" "${STAGE_DIR}/DarkniusX Module.png"
install -m 0755 "${ROOT_DIR}/customize.sh" "${STAGE_DIR}/customize.sh"
install -m 0755 "${ROOT_DIR}/service.sh" "${STAGE_DIR}/service.sh"
install -m 0755 "${ROOT_DIR}/action.sh" "${STAGE_DIR}/action.sh"
install -m 0755 "${ROOT_DIR}/uninstall.sh" "${STAGE_DIR}/uninstall.sh"
cp -R "${ROOT_DIR}/META-INF" "${STAGE_DIR}/META-INF"

cp -R "${ROOT_DIR}/webroot" "${STAGE_DIR}/webroot"
mkdir -p "${STAGE_DIR}/system"
cp -R "${ROOT_DIR}/system/xbin" "${STAGE_DIR}/system/xbin"

mkdir -p "${STAGE_DIR}/cleaner"
cp -R "${ROOT_DIR}/cleaner/." "${STAGE_DIR}/cleaner/"

mkdir -p "${STAGE_DIR}/system/bin"
for script in darknius dx cleaner darknius-lod darknius-thermal darknius-fstrim darknius-vm darknius-doze darknius-flush darknius-freeze darknius-debloat; do
  if [ ! -f "${ROOT_DIR}/scripts/${script}" ]; then
    echo "error: missing source script scripts/${script}" >&2
    exit 1
  fi
  install -m 0755 "${ROOT_DIR}/scripts/${script}" "${STAGE_DIR}/system/bin/${script}"
done

find "${STAGE_DIR}" -type d -exec chmod 0755 {} +
find "${STAGE_DIR}" -type f -exec chmod 0644 {} +

chmod 0755 \
  "${STAGE_DIR}/customize.sh" \
  "${STAGE_DIR}/service.sh" \
  "${STAGE_DIR}/action.sh" \
  "${STAGE_DIR}/uninstall.sh" \
  "${STAGE_DIR}/META-INF/com/google/android/update-binary"
chmod 0755 "${STAGE_DIR}/system/bin/"*
chmod 0755 "${STAGE_DIR}/system/xbin/"*
chmod 0755 "${STAGE_DIR}/cleaner/"*

(
  cd "${STAGE_DIR}"
  zip -r -9 -X "${OUTPUT}" . \
    -x '.git/*' \
    -x 'build/*' \
    -x 'dist/*' \
    -x '*.zip' >/dev/null
)

ZIP_LIST="$(unzip -Z1 "${OUTPUT}")"
for required in \
  module.prop \
  "DarkniusX Module.png" \
  customize.sh \
  service.sh \
  action.sh \
  system/bin/darknius \
  system/bin/cleaner \
  system/bin/darknius-lod \
  system/bin/darknius-thermal \
  system/bin/darknius-fstrim \
  system/bin/darknius-vm \
  system/bin/darknius-doze \
  system/bin/darknius-flush \
  system/bin/darknius-freeze \
  system/bin/darknius-debloat \
  cleaner/cleaner.service \
  webroot/index.html \
  webroot/banner.png \
  webroot/style.css \
  webroot/app.js; do
  if ! printf '%s\n' "${ZIP_LIST}" | grep -qxF "${required}"; then
    echo "error: packaged module is missing ${required}" >&2
    exit 1
  fi
done

echo "==> Created ${OUTPUT}"
echo "    size: $(du -h "${OUTPUT}" | cut -f1)"
if command -v sha256sum >/dev/null 2>&1; then
  echo "    sha256: $(sha256sum "${OUTPUT}" | cut -d' ' -f1)"
fi
