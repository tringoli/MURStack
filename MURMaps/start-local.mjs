#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const args = new Set(process.argv.slice(2));
const useDev = args.has('--dev');
const forceBuild = args.has('--build');
const forceReinstall = args.has('--reinstall');
const noOpen = args.has('--no-open');

const [majorNode, minorNode] = process.versions.node
  .split('.')
  .map((part) => Number.parseInt(part, 10) || 0);

if (majorNode < 18) {
  console.error(
    `[MURMaps] Требуется Node.js 18 или новее (установлена версия ${process.versions.node}).`
  );
  process.exit(1);
}

const isWin = process.platform === 'win32';
const currentPlatformKey = `${process.platform}-${process.arch}`;

export function supportsNativeTypeScript(major = majorNode, minor = minorNode) {
  return major > 22 || (major === 22 && minor >= 6);
}

function getEsbuildBinaryRelativePath(platform) {
  return platform === 'win32' ? 'esbuild.exe' : path.join('bin', 'esbuild');
}

function checkEsbuildScope(scopeDir, platform, arch, label) {
  const platformKey = `${platform}-${arch}`;
  if (!fs.existsSync(scopeDir)) {
    return {
      status: 'platform-mismatch',
      reason: `Отсутствует нативный бинарник ${label}/${platformKey}`,
    };
  }
  try {
    const entries = fs.readdirSync(scopeDir);
    if (!entries.includes(platformKey)) {
      const found = entries.length > 0 ? entries[0] : 'пусто';
      return {
        status: 'platform-mismatch',
        reason: `Обнаружен ${label}/${found} вместо ${label}/${platformKey}`,
      };
    }
    const binPath = path.join(scopeDir, platformKey, getEsbuildBinaryRelativePath(platform));
    if (!fs.existsSync(binPath)) {
      return {
        status: 'platform-mismatch',
        reason: `Не найден исполняемый файл ${label}/${platformKey}/${getEsbuildBinaryRelativePath(platform)}`,
      };
    }
  } catch {
    return {
      status: 'platform-mismatch',
      reason: `Не удалось прочитать ${label}`,
    };
  }
  return null;
}

/**
 * Checks whether `node_modules` is missing, incomplete, or contains native binaries
 * installed on a different operating system / CPU architecture (for example, Linux
 * `@esbuild/linux-x64`, `@rolldown/binding-linux-x64-gnu`, `@tailwindcss/oxide-linux-x64-gnu`,
 * or `lightningcss-linux-x64-gnu` inside an archive opened on Windows).
 */
export function inspectNodeModulesState(
  nodeModulesDir,
  platform = process.platform,
  arch = process.arch
) {
  if (!fs.existsSync(nodeModulesDir)) {
    return { status: 'missing', reason: 'Папка node_modules отсутствует' };
  }

  const platformKey = `${platform}-${arch}`;
  const markerFile = path.join(nodeModulesDir, '.murmaps-platform');
  if (fs.existsSync(markerFile)) {
    try {
      const saved = fs.readFileSync(markerFile, 'utf8').trim();
      if (saved && saved !== platformKey) {
        return {
          status: 'platform-mismatch',
          reason: `Зависимости установлены для ${saved}, а текущая система — ${platformKey}`,
        };
      }
    } catch {
      // Ignore unreadable marker and fall through to native binary checks
    }
  }

  // 1. Check @esbuild native binary (always check if esbuild or @esbuild exists, including nested in tsx)
  const rootEsbuildScope = path.join(nodeModulesDir, '@esbuild');
  if (
    fs.existsSync(rootEsbuildScope) ||
    fs.existsSync(path.join(nodeModulesDir, 'esbuild', 'package.json'))
  ) {
    const rootMismatch = checkEsbuildScope(rootEsbuildScope, platform, arch, '@esbuild');
    if (rootMismatch) return rootMismatch;
  }

  const nestedTsxEsbuild = path.join(nodeModulesDir, 'tsx', 'node_modules', '@esbuild');
  if (fs.existsSync(nestedTsxEsbuild)) {
    const nestedMismatch = checkEsbuildScope(
      nestedTsxEsbuild,
      platform,
      arch,
      'tsx/@esbuild'
    );
    if (nestedMismatch) return nestedMismatch;
  }

  // 2. Check @rolldown native bindings (required by Vite 8)
  const rolldownScope = path.join(nodeModulesDir, '@rolldown');
  if (fs.existsSync(rolldownScope)) {
    try {
      const bindings = fs
        .readdirSync(rolldownScope)
        .filter((name) => name.startsWith('binding-'));
      if (
        bindings.length > 0 &&
        !bindings.some((name) => name.startsWith(`binding-${platformKey}`))
      ) {
        return {
          status: 'platform-mismatch',
          reason: `Обнаружен @rolldown/${bindings[0]} вместо binding-${platformKey}`,
        };
      }
    } catch {
      // Ignore read errors
    }
  }

  // 3. Check @tailwindcss oxide native bindings (ignore universal wasm32 fallback)
  const tailwindScope = path.join(nodeModulesDir, '@tailwindcss');
  if (fs.existsSync(tailwindScope)) {
    try {
      const oxides = fs
        .readdirSync(tailwindScope)
        .filter((name) => name.startsWith('oxide-') && !name.includes('wasm'));
      if (oxides.length > 0 && !oxides.some((name) => name.startsWith(`oxide-${platformKey}`))) {
        return {
          status: 'platform-mismatch',
          reason: `Обнаружен @tailwindcss/${oxides[0]} вместо oxide-${platformKey}`,
        };
      }
    } catch {
      // Ignore read errors
    }
  }

  // 4. Check lightningcss native bindings (used by Tailwind v4)
  try {
    const topEntries = fs.readdirSync(nodeModulesDir);
    const lightningNative = topEntries.filter(
      (name) => name.startsWith('lightningcss-') && !name.includes('wasm')
    );
    if (
      lightningNative.length > 0 &&
      !lightningNative.some((name) => name.startsWith(`lightningcss-${platformKey}`))
    ) {
      return {
        status: 'platform-mismatch',
        reason: `Обнаружен ${lightningNative[0]} вместо lightningcss-${platformKey}`,
      };
    }
  } catch {
    // Ignore read errors
  }

  // 5. Verify core build/dev packages exist
  const requiredFiles = [
    path.join(nodeModulesDir, 'express', 'package.json'),
    path.join(nodeModulesDir, 'vite', 'package.json'),
    path.join(nodeModulesDir, 'esbuild', 'package.json'),
    path.join(nodeModulesDir, 'tsx', 'dist', 'cli.mjs'),
  ];
  for (const reqFile of requiredFiles) {
    if (!fs.existsSync(reqFile)) {
      return {
        status: 'incomplete',
        reason: `Не хватает обязательного пакета (${path.relative(nodeModulesDir, reqFile)})`,
      };
    }
  }

  return { status: 'ok', reason: '' };
}

/**
 * Resolves whether MURMaps can boot straight into zero-native-binary production mode
 * (only requiring pure-JS `express` + `dist/`), or needs native deps/build/dev mode.
 */
export function resolveLaunchMode(rootDir, options = {}) {
  const {
    dev = false,
    build = false,
    reinstall = false,
    nodeMajor = majorNode,
    nodeMinor = minorNode,
  } = options;

  const distIndex = path.join(rootDir, 'dist', 'index.html');
  const distServer = path.join(rootDir, 'dist', 'server.mjs');
  const hasDistClient = fs.existsSync(distIndex);
  const hasDistServer = fs.existsSync(distServer);
  const nativeTs = supportsNativeTypeScript(nodeMajor, nodeMinor);

  if (dev) {
    return {
      mode: 'development',
      needsBuild: false,
      needsNativeDeps: true,
      serverEntry: path.join(rootDir, 'server.ts'),
      useDirectNode: nativeTs,
    };
  }

  // Fast portable production launch: if dist/ is already built, run pure JS directly
  // without touching esbuild, tsx, vite, or any OS-specific native bindings!
  if (hasDistClient && !build && !reinstall && (hasDistServer || nativeTs)) {
    return {
      mode: 'production',
      needsBuild: false,
      needsNativeDeps: false,
      serverEntry: hasDistServer ? distServer : path.join(rootDir, 'server.ts'),
      useDirectNode: true,
    };
  }

  return {
    mode: 'production',
    needsBuild: true,
    needsNativeDeps: true,
    serverEntry: distServer,
    useDirectNode: true,
  };
}

function findBundledNpmCli() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = isWin
    ? [path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : [
        path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
      ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function runNpm(npmArgs, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const mergedEnv = { ...process.env, ...extraEnv };
    // Never let a user's global npm_config_omit=optional drop @esbuild / @rolldown binaries
    if (mergedEnv.npm_config_omit && mergedEnv.npm_config_omit.includes('optional')) {
      delete mergedEnv.npm_config_omit;
    }

    const npmCli = findBundledNpmCli();
    let child;
    if (npmCli) {
      // Spawning node + npm-cli.js directly avoids cmd.exe quoting, Cyrillic path, and AutoRun bugs on Windows
      child = spawn(process.execPath, [npmCli, ...npmArgs], {
        cwd: __dirname,
        stdio: 'inherit',
        shell: false,
        env: mergedEnv,
      });
    } else if (isWin) {
      child = spawn('cmd.exe', ['/d', '/s', '/c', `npm ${npmArgs.join(' ')}`], {
        cwd: __dirname,
        stdio: 'inherit',
        shell: false,
        env: mergedEnv,
      });
    } else {
      child = spawn('npm', npmArgs, {
        cwd: __dirname,
        stdio: 'inherit',
        shell: false,
        env: mergedEnv,
      });
    }

    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`npm ${npmArgs.join(' ')} завершился с кодом ${code}`));
    });
  });
}

function safeRemoveNodeModules(nodeModulesDir) {
  if (!fs.existsSync(nodeModulesDir)) return;
  try {
    fs.rmSync(nodeModulesDir, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 300,
    });
    return;
  } catch {
    // On Windows, Defender/Explorer can temporarily lock files inside node_modules.
    // Renaming the folder out of the way lets a clean npm install succeed immediately.
  }

  const backupDir = `${nodeModulesDir}._old_${Date.now()}`;
  try {
    fs.renameSync(nodeModulesDir, backupDir);
    try {
      fs.rmSync(backupDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      console.log(
        `[MURMaps] Старая папка перемещена в ${path.basename(backupDir)} (можно удалить вручную).`
      );
    }
  } catch (renameErr) {
    throw new Error(
      `Не удалось очистить node_modules (${renameErr instanceof Error ? renameErr.message : renameErr}). Закройте программы, открывшие эту папку, и удалите node_modules вручную.`
    );
  }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, '0.0.0.0');
  });
}

async function findAvailablePort(startPort) {
  for (let p = startPort; p < startPort + 25; p++) {
    if (await isPortFree(p)) return p;
  }
  return startPort;
}

async function waitForServerReady(url, timeoutMs = 20000) {
  const healthUrl = `${url}/api/health`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(healthUrl);
      if (res.ok) return true;
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        shell: false,
      }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Non-fatal if running headless or without xdg-open
  }
}

function writePlatformMarker(nodeModulesDir) {
  try {
    fs.writeFileSync(
      path.join(nodeModulesDir, '.murmaps-platform'),
      `${currentPlatformKey}\n`,
      'utf8'
    );
  } catch {
    // Non-fatal
  }
}

async function runNpmInstall() {
  const baseArgs = ['install', '--include=optional', '--no-audit', '--no-fund'];
  try {
    await runNpm(baseArgs);
  } catch (err) {
    console.log(
      '[MURMaps] Стандартная установка npm завершилась ошибкой. Повтор с --legacy-peer-deps...'
    );
    await runNpm([...baseArgs, '--legacy-peer-deps']);
    void err;
  }
}

async function ensurePureJsExpress(nodeModulesDir) {
  const expressPkg = path.join(nodeModulesDir, 'express', 'package.json');
  if (fs.existsSync(expressPkg)) {
    return;
  }
  console.log('[MURMaps] Установка зависимостей (npm install)...');
  await runNpmInstall();
  writePlatformMarker(nodeModulesDir);
}

async function cleanReinstallForCurrentOs(nodeModulesDir, removeLockfile = false) {
  safeRemoveNodeModules(nodeModulesDir);
  if (removeLockfile) {
    const lockFile = path.join(__dirname, 'package-lock.json');
    if (fs.existsSync(lockFile)) {
      try {
        fs.rmSync(lockFile, { force: true });
      } catch {
        // Non-fatal
      }
    }
  }
  await runNpmInstall();
  writePlatformMarker(nodeModulesDir);
}

async function ensureNativeDependencies(nodeModulesDir) {
  const state = forceReinstall
    ? { status: 'platform-mismatch', reason: 'Запрошена переустановка (--reinstall)' }
    : inspectNodeModulesState(nodeModulesDir);

  if (state.status === 'ok') {
    const markerFile = path.join(nodeModulesDir, '.murmaps-platform');
    if (!fs.existsSync(markerFile)) {
      writePlatformMarker(nodeModulesDir);
    }
    return false;
  }

  if (state.status === 'platform-mismatch') {
    console.log(`[MURMaps] ${state.reason}.`);
    console.log(
      `[MURMaps] Очистка зависимостей от другой ОС и переустановка для ${currentPlatformKey}...`
    );
    // Remove stale cross-OS package-lock.json as well so npm does not skip optional Windows binaries (npm/cli#4828)
    await cleanReinstallForCurrentOs(nodeModulesDir, true);
  } else {
    console.log(`[MURMaps] ${state.reason}. Установка зависимостей (npm install)...`);
    await runNpmInstall();
    writePlatformMarker(nodeModulesDir);
  }

  // Post-install sanity check: if npm still missed an optional binary on Windows, do one clean retry without lockfile
  const afterState = inspectNodeModulesState(nodeModulesDir);
  if (afterState.status !== 'ok') {
    console.log(
      `[MURMaps] После установки обнаружена проблема (${afterState.reason}). Повторная чистая установка для ${currentPlatformKey}...`
    );
    await cleanReinstallForCurrentOs(nodeModulesDir, true);
  }

  return true;
}

async function main() {
  const nodeModulesDir = path.join(__dirname, 'node_modules');
  const plan = resolveLaunchMode(__dirname, {
    dev: useDev,
    build: forceBuild,
    reinstall: forceReinstall,
  });

  let reinstalled = false;
  if (plan.needsNativeDeps) {
    reinstalled = await ensureNativeDependencies(nodeModulesDir);
  } else {
    await ensurePureJsExpress(nodeModulesDir);
  }

  if (plan.needsBuild) {
    console.log('[MURMaps] Сборка портативного бандла (npm run build)...');
    try {
      await runNpm(['run', 'build']);
    } catch (buildErr) {
      if (reinstalled) {
        throw buildErr;
      }
      console.log(
        `[MURMaps] Сборка завершилась ошибкой. Попытка чистой переустановки зависимостей под ${currentPlatformKey}...`
      );
      await cleanReinstallForCurrentOs(nodeModulesDir, true);
      await runNpm(['run', 'build']);
    }
  }

  const desiredPort = Number(process.env.PORT || 3000);
  const port = await findAvailablePort(desiredPort);
  if (port !== desiredPort) {
    console.log(`[MURMaps] Порт ${desiredPort} занят — используется свободный порт ${port}.`);
  }

  let execPath = process.execPath;
  let finalArgs = [plan.serverEntry];

  if (!plan.useDirectNode) {
    const tsxCli = path.join(__dirname, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    if (fs.existsSync(tsxCli)) {
      execPath = process.execPath;
      finalArgs = [tsxCli, plan.serverEntry];
    } else if (isWin) {
      execPath = 'cmd.exe';
      finalArgs = ['/d', '/s', '/c', 'npx tsx server.ts'];
    } else {
      execPath = 'npx';
      finalArgs = ['tsx', 'server.ts'];
    }
  }

  const env = {
    ...process.env,
    PORT: String(port),
    NODE_ENV: plan.mode,
  };

  const url = `http://localhost:${port}`;
  console.log(
    `[MURMaps] Запуск сервера на ${url} (${plan.mode}, ${currentPlatformKey})...`
  );

  const serverProc = spawn(execPath, finalArgs, {
    cwd: __dirname,
    stdio: 'inherit',
    shell: false,
    env,
  });

  if (!noOpen) {
    waitForServerReady(url).then((ready) => {
      if (ready && !serverProc.killed) {
        openBrowser(url);
      }
    });
  }

  const shutdown = (sig) => {
    if (!serverProc.killed) {
      serverProc.kill(sig);
    }
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  serverProc.on('exit', (code) => {
    process.exit(code ?? 0);
  });
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  main().catch((err) => {
    console.error('[MURMaps] Ошибка запуска:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
