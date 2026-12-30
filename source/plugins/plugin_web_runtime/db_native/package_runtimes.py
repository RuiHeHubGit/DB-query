#!/usr/bin/env python3
"""Build Windows runtime zips for DB Query's on-demand native drivers.

Helpers must be compiled first (see README.md). This script collects ldd
dependencies, license files and writes:

  runtime_web_db_mysql-1.0.0-windows.zip
  runtime_web_db_postgres-1.0.0-windows.zip
  runtime_web_db_mongosh-2.14.4-windows.zip
"""

from __future__ import annotations

import argparse
import hashlib
import re
import shutil
import subprocess
import zipfile
from pathlib import Path


REPO = Path(__file__).resolve().parents[3]
NATIVE_DIR = REPO / "plugins" / "plugin_web_runtime" / "db_native"

PACKAGES = [
    ("runtime_web_db_mysql-1.0.0-windows.zip", "xtool_db_mysql.dll", "web_db_mysql"),
    ("runtime_web_db_postgres-1.0.0-windows.zip", "xtool_db_postgres.dll", "web_db_postgres"),
]

LICENSE_DIRS = [
    "libmariadbclient",
    "curl",
    "openssl",
    "zlib",
    "zstd",
    "brotli",
    "nghttp2",
    "nghttp3",
    "ngtcp2",
    "libpsl",
    "libssh2",
    "libiconv",
    "libunistring",
    "libwinpthread",
    "gettext-runtime",
    "cjson",
]

POSTGRES_LICENSE = """PostgreSQL Database Management System
(also known as Postgres, formerly as Postgres95)

Portions Copyright (c) 1996-2026, The PostgreSQL Global Development Group

Portions Copyright (c) 1994, The Regents of the University of California

Permission to use, copy, modify, and distribute this software and its documentation
for any purpose, without fee, and without a written agreement is hereby granted,
provided that the above copyright notice and this paragraph and the following two
paragraphs appear in all copies.

IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR DIRECT,
INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING LOST PROFITS,
ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS DOCUMENTATION, EVEN IF THE UNIVERSITY
OF CALIFORNIA HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES, INCLUDING, BUT
NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE. THE SOFTWARE PROVIDED HEREUNDER IS ON AN "AS IS" BASIS, AND THE UNIVERSITY OF
CALIFORNIA HAS NO OBLIGATIONS TO PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS,
OR MODIFICATIONS.
"""

NOTICES = """Third-party components in this runtime

MySQL helper: MariaDB Connector/C, cJSON, cURL, OpenSSL, zlib, zstd, Brotli,
nghttp2, nghttp3, ngtcp2, libidn2, libpsl, libssh2, gettext/libintl, libiconv,
libunistring and winpthreads.

PostgreSQL helper: libpq, cJSON, OpenSSL, gettext/libintl, libiconv, libunistring
and winpthreads.

The license texts available for these components are under licenses/. libidn2 is
distributed under the GNU Lesser General Public License v3.0 or later; see the
upstream libidn2 package for the full license text.
"""


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def ldd_dependencies(helper: Path, msys2: Path) -> list[str]:
    bash = msys2 / "usr" / "bin" / "bash.exe"
    helper_unix = helper.as_posix()
    if re.match(r"^[A-Za-z]:/", helper_unix):
        helper_unix = "/" + helper_unix[0].lower() + helper_unix[2:]
    command = (
        "export PATH=/mingw64/bin:/usr/bin:$PATH; "
        f"ldd '{helper_unix}'"
    )
    completed = subprocess.run(
        [str(bash), "-lc", command],
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        check=False,
    )
    if completed.returncode != 0:
        raise RuntimeError(f"ldd failed for {helper}:\n{completed.stdout}")
    names: set[str] = set()
    for line in completed.stdout.splitlines():
        match = re.search(r"=>\s+/mingw64/bin/(\S+)", line)
        if match:
            names.add(match.group(1))
    return sorted(names)


def copy_licenses(destination: Path, msys2: Path) -> None:
    license_root = msys2 / "mingw64" / "share" / "licenses"
    for name in LICENSE_DIRS:
        source = license_root / name
        if not source.is_dir():
            print(f"warning: license directory not found: {source}")
            continue
        target = destination / "licenses" / name
        target.mkdir(parents=True)
        for file in source.rglob("*"):
            if file.is_file():
                relative = file.relative_to(source)
                target_file = target / relative
                target_file.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(file, target_file)


def write_manual_licenses(destination: Path) -> None:
    target = destination / "licenses" / "postgresql"
    target.mkdir(parents=True)
    (target / "LICENSE").write_text(POSTGRES_LICENSE, encoding="utf-8")
    (destination / "THIRD_PARTY_NOTICES.txt").write_text(NOTICES, encoding="utf-8")


def build_zip(source: Path, output: Path) -> tuple[int, str]:
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for file in sorted(source.rglob("*")):
            if file.is_file():
                archive.write(file, file.relative_to(source).as_posix())
    return output.stat().st_size, sha256(output)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--msys2", type=Path, default=Path("D:/msys64"))
    parser.add_argument(
        "--out-dir", type=Path, default=REPO / ".tmp" / "db_runtime_packages"
    )
    parser.add_argument(
        "--mongosh-zip",
        type=Path,
        default=REPO / ".tmp" / "mongosh-2.14.4-win32-x64.zip",
    )
    args = parser.parse_args()

    helpers = NATIVE_DIR / "out"
    if not helpers.is_dir():
        raise SystemExit(f"helper build directory not found: {helpers}")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    staging = args.out_dir / "_staging"
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir()

    for zip_name, helper_name, runtime_id in PACKAGES:
        helper = helpers / helper_name
        if not helper.is_file():
            raise SystemExit(f"helper not found: {helper}")
        target = staging / runtime_id
        target.mkdir()
        shutil.copy2(helper, target / helper_name)
        for dependency in ldd_dependencies(helper, args.msys2):
            source = args.msys2 / "mingw64" / "bin" / dependency
            if source.is_file():
                shutil.copy2(source, target / dependency)
            else:
                raise SystemExit(f"missing dependency: {source}")
        copy_licenses(target, args.msys2)
        write_manual_licenses(target)
        size, digest = build_zip(target, args.out_dir / zip_name)
        print(f"{zip_name} size={size} sha256={digest}")

    if args.mongosh_zip.is_file():
        mongosh_name = "runtime_web_db_mongosh-2.14.4-windows.zip"
        target = args.out_dir / mongosh_name
        shutil.copy2(args.mongosh_zip, target)
        print(f"{mongosh_name} size={target.stat().st_size} sha256={sha256(target)}")
    else:
        print(f"warning: mongosh zip not found: {args.mongosh_zip}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
