"""The eSpeak-ng source offer (GPL-3.0-or-later): every file the native release publishes as eSpeak-ng's corresponding
source is named in the notice shipped in NOTICES.txt, and the release publishes the two build files this repository
patches (patches/audio.cpp.json) — espeak_static.cmake carries the data-path size (SOKUJI_ESPEAK_PATH_HOME) that
espeak_patch.cmake hands eSpeak-ng, so the published patch alone would build a different library."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = (ROOT / '.github' / 'workflows' / 'native-build.yml').read_text()
NOTICE = (ROOT / 'native' / 'ci' / 'espeak-ng-SOURCE.txt').read_text()


def released_espeak_files() -> set[str]:
    return set(re.findall(r'^\s+release/(espeak[\w.-]+)\s*$', WORKFLOW, re.M))


def test_the_release_publishes_both_patched_espeak_build_files():
    assert {'espeak-ng-1.52.0.tar.gz', 'espeak_patch.cmake', 'espeak_static.cmake'} <= released_espeak_files()


def test_the_source_collection_step_copies_what_the_release_publishes():
    collected = set(re.findall(r'(espeak[\w.-]+\.(?:cmake|tar\.gz))', WORKFLOW.split('espeak-source', 1)[1].split('upload-artifact', 1)[0]))
    assert released_espeak_files() <= collected


def test_the_notice_names_every_published_espeak_file():
    for name in released_espeak_files():
        assert name in NOTICE, name
