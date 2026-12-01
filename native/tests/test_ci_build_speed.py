"""native-build's build-time levers (task #219): the op-recording drift gate — a second full build of ggml and every
engine — runs on one lane only, since what it checks in CI (the ASR and translation recordings; TTS is skipped on the
CPU-only record tree) is the same on every platform; and the POSIX lanes compile through ccache with its directory kept
in the GitHub cache, so a run whose engine pins did not move reuses the last run's objects."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = (ROOT / '.github' / 'workflows' / 'native-build.yml').read_text()
BUILD_SH = (ROOT / 'native' / 'ci' / 'build.sh').read_text()


def step(name: str) -> str:
    """The text of the workflow step whose name starts with `name`, up to the next step."""
    start = WORKFLOW.index(f'- name: {name}')
    nxt = WORKFLOW.find('\n      - ', start + 1)
    return WORKFLOW[start:nxt if nxt != -1 else None]


def test_the_op_recording_gate_runs_on_linux_x64_only():
    for name in ('Build, test, app archive (POSIX)', 'Build, test, app archive (Windows)'):
        body = step(name)
        assert re.search(r"SOKUJI_BUILD_RECORD: \$\{\{ matrix\.sku == 'linux-x64' && '1' \|\| '0' \}\}", body), name


def test_build_sh_compiles_through_ccache_when_it_is_there():
    assert 'command -v ccache' in BUILD_SH
    assert '-DCMAKE_C_COMPILER_LAUNCHER=ccache' in BUILD_SH and '-DCMAKE_CXX_COMPILER_LAUNCHER=ccache' in BUILD_SH
    # both trees, the lane's and the record tree, go through the same launcher arguments
    # the bash 3.2 (macOS) form under `set -u`: a bare "${LAUNCHER[@]}" of an empty array is an unbound variable there
    assert BUILD_SH.count('${LAUNCHER[@]+"${LAUNCHER[@]}"}') >= 2


def test_build_sh_clears_a_cached_launcher_when_ccache_is_gone():
    # CMake keeps a -D launcher in a reused tree's cache: without ccache the script sets both to empty, or a tree first
    # configured with ccache would keep calling the missing ccache.
    assert '-DCMAKE_C_COMPILER_LAUNCHER= -DCMAKE_CXX_COMPILER_LAUNCHER=' in BUILD_SH


def test_the_posix_lanes_keep_the_ccache_directory_in_the_github_cache():
    body = step('ccache (POSIX)')
    assert "runner.os != 'Windows'" in body
    assert 'actions/cache@v4' in body
    assert 'key: ccache-${{ matrix.sku }}-' in body and 'restore-keys: ccache-${{ matrix.sku }}-' in body
    assert 'CCACHE_DIR' in WORKFLOW
    # the cache step comes before the build that fills it
    assert WORKFLOW.index('- name: ccache (POSIX)') < WORKFLOW.index('- name: Build, test, app archive (POSIX)')
