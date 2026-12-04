import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  copyFile,
  lstat,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { gt, valid } from "semver";

const execute = promisify(execFile);
const command = (file: string, args: readonly string[]) => execute(file, [...args], { timeout: 180_000 });

interface InstalledMacApp {
  readonly version: string;
  readonly identifier: string;
  readonly arch: string;
  readonly team: string | null;
}

interface CandidateMacApp {
  readonly version: string;
  readonly identifier: string;
  readonly arches: readonly string[];
  readonly team: string | null;
}

export function validateMacUpdate(installed: InstalledMacApp, candidate: CandidateMacApp): void {
  if (candidate.identifier !== installed.identifier) throw new Error("安装包不是当前 Squad 应用。");
  if (!valid(candidate.version) || !valid(installed.version) || !gt(candidate.version, installed.version))
    throw new Error("本地安装包没有比当前版本更新，不进行降级或重复安装。");
  if (!candidate.arches.includes(installed.arch)) throw new Error("安装包不支持这台 Mac 的芯片架构。");
  if (installed.team !== null && installed.team !== candidate.team)
    throw new Error("安装包的签名发布者与当前版本不一致。");
}

async function plist(bundle: string, field: string): Promise<string> {
  const result = await command("/usr/libexec/PlistBuddy", [
    "-c",
    `Print :${field}`,
    join(bundle, "Contents", "Info.plist"),
  ]);
  return result.stdout.trim();
}

export function machArchitectures(bytes: Buffer): string[] {
  if (bytes.length < 8) return [];
  const magic = bytes.readUInt32BE(0);
  const swapped = [0xbebafeca, 0xbfbafeca, 0xcffaedfe].includes(magic);
  const read = (offset: number) => (swapped ? bytes.readUInt32LE(offset) : bytes.readUInt32BE(offset));
  const cpuName = (cpu: number) => (cpu === 0x0100000c ? ["arm64"] : cpu === 0x01000007 ? ["x86_64"] : []);
  if ([0xfeedfacf, 0xcffaedfe].includes(magic)) return cpuName(read(4));
  if (![0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca].includes(magic)) return [];
  const stride = [0xcafebabf, 0xbfbafeca].includes(magic) ? 32 : 20;
  const count = read(4);
  if (count > 32 || bytes.length < 8 + count * stride) return [];
  return Array.from({ length: count }, (_, index) => cpuName(read(8 + index * stride))).flat();
}

async function architectures(path: string): Promise<string[]> {
  const file = await open(path, "r");
  try {
    const buffer = Buffer.alloc(8 + 32 * 32);
    const { bytesRead } = await file.read(buffer);
    return machArchitectures(buffer.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

function installedBundle(executable: string): string {
  return dirname(dirname(dirname(executable)));
}

async function quarantineAttribute(path: string): Promise<string | undefined> {
  const attr = "com.apple.quarantine";
  const attributes = (await command("/usr/bin/xattr", [path])).stdout.split(/\r?\n/);
  if (!attributes.includes(attr)) return undefined;
  return (await command("/usr/bin/xattr", ["-px", attr, path])).stdout.replace(/\s/g, "");
}

async function signature(bundle: string): Promise<{ team: string | null; adHoc: boolean }> {
  const result = await command("/usr/bin/codesign", ["--display", "--verbose=4", bundle]);
  const info = result.stderr;
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(info)?.[1];
  return {
    team: /^Authority=Developer ID Application:/m.test(info) ? (team ?? null) : null,
    adHoc: /^Signature=adhoc$/m.test(info),
  };
}

async function verifySignature(bundle: string, requirement?: string): Promise<void> {
  try {
    await command("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
    if (requirement !== undefined) await command("/usr/bin/codesign", ["--verify", `-R=${requirement}`, bundle]);
  } catch {
    throw new Error("安装包的应用签名校验失败，没有安装。");
  }
}

async function detachUpdateImage(image: string, mount: string, stage: string): Promise<void> {
  try {
    await command("/usr/bin/hdiutil", ["detach", mount]);
    return;
  } catch {
    const snapshot = join(stage, "attached-images.plist");
    await writeFile(snapshot, (await command("/usr/bin/hdiutil", ["info", "-plist"])).stdout, { mode: 0o600 });
    const parsed = JSON.parse((await command("/usr/bin/plutil", ["-convert", "json", "-o", "-", snapshot])).stdout) as {
      images?: { "image-path"?: string; "system-entities"?: { "dev-entry"?: string }[] }[];
    };
    const attached = parsed.images?.find((entry) => entry["image-path"] === image);
    if (attached === undefined) return;
    const device = attached["system-entities"]
      ?.map((entry) => entry["dev-entry"])
      .find((entry): entry is string => entry !== undefined && /^\/dev\/disk\d+$/.test(entry));
    if (device === undefined) throw new Error("无法确定更新镜像的设备。");
    await command("/usr/bin/hdiutil", ["detach", device]);
  }
}

export interface PreparedMacUpdate {
  readonly version: string;
  readonly source: string;
  readonly target: string;
  readonly stage: string;
  readonly stagedApp: string;
  readonly backup: string;
  readonly team: string | null;
  readonly targetIdentity: readonly [string, string];
  discard(): Promise<void>;
}

export async function prepareMacLocalUpdate(options: {
  readonly source: string;
  readonly executable: string;
  readonly version: string;
  readonly arch: "arm64" | "x86_64";
}): Promise<PreparedMacUpdate> {
  const target = installedBundle(await realpath(options.executable));
  const targetStat = await lstat(target, { bigint: true });
  if (!target.endsWith(".app") || !targetStat.isDirectory()) throw new Error("没有找到当前 Squad 的安装目录。");
  try {
    await access(dirname(target), constants.W_OK | constants.X_OK);
  } catch {
    throw new Error("当前安装目录不可写。请通过 Finder 手动更新，不会改动旧版。");
  }
  const source = await realpath(options.source);
  const image = await stat(source);
  if (!source.toLowerCase().endsWith(".dmg") || !image.isFile() || image.size < 1 || image.size > 1024 ** 3)
    throw new Error("请选择不超过 1 GiB 的 Squad DMG 安装包。");

  const current = await signature(target);
  let requirement: string | undefined;
  if (current.team !== null) {
    const result = await command("/usr/bin/codesign", ["--display", "--requirements", "-", target]);
    requirement = /^designated => (.+)$/m.exec(`${result.stdout}\n${result.stderr}`)?.[1];
    if (requirement === undefined) throw new Error("无法验证当前 Squad 的发布者。");
  } else if (!current.adHoc) {
    throw new Error("无法识别当前 Squad 的签名。请使用 Finder 手动更新。");
  }

  const stage = await mkdtemp(join(dirname(target), ".squad-update-"));
  const stagedApp = join(stage, "Squad.app");
  const backup = join(stage, "Previous Squad.app");
  const discard = () => rm(stage, { recursive: true, force: true });
  let ready = false;
  let retainStage = false;
  try {
    const localImage = join(stage, "update.dmg");
    await command("/usr/bin/ditto", ["--qtn", source, localImage]);
    const quarantine = await quarantineAttribute(localImage);
    const mount = await mkdtemp(join(tmpdir(), "squad-dmg-"));
    let mounted = false;
    try {
      await command("/usr/bin/hdiutil", ["verify", localImage]);
      await command("/usr/bin/hdiutil", [
        "attach",
        localImage,
        "-readonly",
        "-nobrowse",
        "-noautoopen",
        "-mountpoint",
        mount,
      ]);
      mounted = true;
      const app = join(mount, "Squad.app");
      if (!(await lstat(app)).isDirectory() || (await realpath(app)) !== join(await realpath(mount), "Squad.app"))
        throw new Error("DMG 根目录没有可验证的 Squad.app。");
      await verifySignature(app, requirement);
      try {
        await access(join(app, "Contents", "Resources", "squad-app-swap"), constants.X_OK);
      } catch {
        throw new Error("此安装包不支持本地自动重启，请通过 Finder 手动安装。");
      }
      const signing = await signature(app);
      if (signing.team === null && !signing.adHoc) throw new Error("不能识别这个安装包的签名。");
      const executable = await plist(app, "CFBundleExecutable");
      if (!executable || basename(executable) !== executable || executable === "." || executable === "..")
        throw new Error("安装包的可执行文件无效。");
      const executablePath = await realpath(join(app, "Contents", "MacOS", executable));
      if (!executablePath.startsWith(`${await realpath(app)}/Contents/MacOS/`))
        throw new Error("安装包的可执行文件无效。");
      const version = await plist(app, "CFBundleShortVersionString");
      const identifier = await plist(app, "CFBundleIdentifier");
      const arches = await architectures(executablePath);
      validateMacUpdate(
        {
          version: options.version,
          identifier: await plist(target, "CFBundleIdentifier"),
          arch: options.arch,
          team: current.team,
        },
        { version, identifier, arches, team: signing.team },
      );
      await command("/usr/bin/ditto", ["--qtn", app, stagedApp]);
      if (quarantine !== undefined && (await quarantineAttribute(stagedApp)) === undefined)
        await command("/usr/bin/xattr", ["-wx", "com.apple.quarantine", quarantine, stagedApp]);
      await verifySignature(stagedApp, requirement);
      await command("/usr/bin/hdiutil", ["detach", mount]);
      mounted = false;
      await rm(localImage);
      await rmdir(mount);
      ready = true;
      return {
        version,
        source,
        target,
        stage,
        stagedApp,
        backup,
        team: signing.team,
        targetIdentity: [String(targetStat.dev), String(targetStat.ino)],
        discard,
      };
    } finally {
      if (!ready) {
        try {
          if (mounted || (await stat(localImage)).isFile()) await detachUpdateImage(localImage, mount, stage);
        } catch {
          retainStage = true;
          throw new Error(`更新镜像未能卸载，已保留在 ${stage}；当前应用未替换。`);
        }
        await rmdir(mount).catch(() => undefined);
      }
    }
  } finally {
    if (!ready && !retainStage) await discard();
  }
}

export const macReplacementScript = `
pid=$1
target=$2
candidate=$3
backup=$4
opener=$5
swap=$6
olddev=$7
oldinode=$8
newdev=$9
shift 9
newinode=$1
nonce=$2
version=$3
stage=$(/usr/bin/dirname "$candidate")
count=0
fail() {
  printf '%s\\n' "$1" >&2
  if [ "$opener" = /usr/bin/open ]; then
    /usr/bin/osascript -e 'display alert "Squad 本地更新未完成" message "旧版已保留或已尝试恢复。请勿删除更新备份。"' </dev/null &
  fi
  exit 1
}
while [ "$pid" -gt 0 ] && kill -0 "$pid" 2>/dev/null; do
  [ "$count" -lt 120 ] || fail "The running Squad did not exit; no replacement was made."
  count=$((count + 1))
  /bin/sleep 1
done
[ ! -e "$backup" ] && [ ! -L "$backup" ] || fail "The backup path already exists."
"$swap" "$target" "$candidate" "$olddev" "$oldinode" "$newdev" "$newinode" || fail "Could not exchange the applications."
if "$opener" -n -a "$target" --args --squad-update-ack "$stage" "$nonce"; then
  count=0
  while [ "$count" -lt 30 ]; do
    if [ "$(/bin/cat "$stage/startup-ack" 2>/dev/null)" = "$nonce:$version" ]; then
      /bin/mv "$candidate" "$backup" || printf '%s\\n' "The old app remains at $candidate." >&2
      printf '%s\\n' "Update installed."
      exit 0
    fi
    newpid=$(/bin/cat "$stage/startup-pid" 2>/dev/null)
    if [ -n "$newpid" ] && ! kill -0 "$newpid" 2>/dev/null; then break; fi
    count=$((count + 1))
    /bin/sleep 1
  done
fi
newpid=$(/bin/cat "$stage/startup-pid" 2>/dev/null)
case "$newpid" in
  ''|*[!0-9]*) ;;
  *)
    running=$(/bin/ps -p "$newpid" -o comm= 2>/dev/null)
    case "$running" in "$target"/Contents/MacOS/*) kill -TERM "$newpid" 2>/dev/null ;; esac
    ;;
esac
if "$swap" "$target" "$candidate" "$newdev" "$newinode" "$olddev" "$oldinode"; then
  "$opener" -a "$target"
  fail "The update did not start; the old app was restored."
fi
fail "The update did not start and automatic rollback failed."
`;

export async function launchMacReplacement(update: PreparedMacUpdate, pid: number, trustedSwap: string) {
  const swap = join(update.stage, "app-swap");
  await copyFile(trustedSwap, swap, constants.COPYFILE_EXCL);
  await access(swap, constants.X_OK);
  const candidate = await lstat(update.stagedApp, { bigint: true });
  const nonce = randomUUID();
  await writeFile(join(update.stage, "startup-request"), `${nonce}:${update.version}\n${update.target}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  const log = await open(join(update.stage, "update.log"), "wx", 0o600);
  try {
    const child = spawn(
      "/bin/sh",
      [
        "-c",
        macReplacementScript,
        "squad-update",
        String(pid),
        update.target,
        update.stagedApp,
        update.backup,
        "/usr/bin/open",
        swap,
        ...update.targetIdentity,
        String(candidate.dev),
        String(candidate.ino),
        nonce,
        update.version,
      ],
      { detached: true, stdio: ["ignore", log.fd, log.fd] },
    );
    await new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("spawn", resolve);
    });
    child.unref();
    return child;
  } finally {
    await log.close();
  }
}

export async function macStartupAcknowledgement(options: {
  readonly args: readonly string[];
  readonly executable: string;
  readonly version: string;
}): Promise<(() => Promise<void>) | undefined> {
  const index = options.args.indexOf("--squad-update-ack");
  if (index === -1) return undefined;
  const stage = options.args[index + 1];
  const nonce = options.args[index + 2];
  if (!stage || !/^\.squad-update-[A-Za-z0-9]+$/.test(basename(stage)) || !nonce || !/^[a-f0-9-]{36}$/.test(nonce))
    return undefined;
  const target = installedBundle(await realpath(options.executable));
  if (dirname(stage) !== dirname(target) || (await realpath(stage)) !== stage) return undefined;
  const info = await lstat(stage);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) return undefined;
  const marker = `${nonce}:${options.version}`;
  if ((await readFile(join(stage, "startup-request"), "utf8")) !== `${marker}\n${target}\n`) return undefined;
  await writeFile(join(stage, "startup-pid"), String(process.pid), { flag: "wx", mode: 0o600 });
  return () => writeFile(join(stage, "startup-ack"), marker, { flag: "wx", mode: 0o600 });
}
