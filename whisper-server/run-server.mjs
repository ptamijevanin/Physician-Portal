import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const pythonPaths =
  process.platform === 'win32'
    ? [
        'whisper-server/.venv-local/Scripts/python.exe',
        'whisper-server/.venv/Scripts/python.exe',
      ]
    : ['whisper-server/.venv-local/bin/python', 'whisper-server/.venv/bin/python'];

const candidates = pythonPaths.map((pythonPath) => path.resolve(pythonPath));
const python = candidates.find((candidate) => {
  if (!existsSync(candidate)) return false;
  return spawnSync(candidate, ['-c', 'import whisper'], { stdio: 'ignore' }).status === 0;
});

if (!python) {
  const availablePython = candidates.find(existsSync);
  if (availablePython) {
    console.error(
      `Whisper is missing from this Python environment. Install it with:\n"${availablePython}" -m pip install -r whisper-server/requirements.txt`,
    );
  } else {
    console.error(
      'Whisper virtual environment not found. Create whisper-server/.venv and install whisper-server/requirements.txt.',
    );
  }
  process.exit(1);
}

const result = spawnSync(python, ['whisper-server/server.py'], { stdio: 'inherit' });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
