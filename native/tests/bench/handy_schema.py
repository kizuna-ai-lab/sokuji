"""Writes speech-model measurements in @handy-computer/models' catalog format (schema 2), so the renderer grades them with
Handy's own code (createCatalog): letter grades from `results[id].accuracy[lang].error`, the speed meter and the
Recommended/Faster picks from `results[id].performance.{accelerated,cpu}` (seconds of speech per second of compute, as
Handy's are seconds of audio per second). One model entry per card × precision, id "<card>@<quant>"."""
import json
import pathlib

REPO = pathlib.Path(__file__).resolve().parents[3]
HANDY = REPO / 'node_modules' / '@handy-computer' / 'models' / 'catalog.json'

# Handy averages errors with logarithms (geometric mean): a perfect 0 % would be -inf. Errors are reported to this floor.
ERROR_FLOOR = 0.1


def model_entry(card: str, quant: str, languages: list) -> dict:
    return {
        'id': f'{card}@{quant}', 'name': card, 'description': f'{card} ({quant})', 'repository': '', 'revision': '',
        'previousRevisions': [], 'license': '', 'family': '', 'parameters': '', 'languages': list(languages),
        # Speech is always asked for in one known language: "detection" keeps Handy from treating it as manual.
        'capabilities': {'streaming': False, 'translate': False, 'languageDetection': True, 'timestamps': False},
        'quant': quant.upper(), 'role': 'asr', 'curated': True, 'minEngine': '0.0.0', 'files': {},
    }


# Handy keys these languages by another code (@handy-computer/models languageIdentity): accuracy written under the
# card's code would grade as unmeasured.
HANDY_LANG = {'no': 'nb', 'tl': 'fil', 'iw': 'he'}


def handy_lang(lang: str) -> str:
    return HANDY_LANG.get(lang, lang)


def write_catalog(path, models: list, results: dict, machine: str) -> None:
    """models: [{card, quant, languages}]; results: {(card, quant): {accuracy: {lang: {error, ciLower}}, performance: {…}}}."""
    handy = json.loads(HANDY.read_text(encoding='utf-8'))
    detector = next(m for m in handy['models'] if m['id'] == handy['languageDetector'])
    out = {
        'schema': 2,
        'transcribeCpp': handy['transcribeCpp'],
        'methodology': handy['methodology'],
        'benchmarks': {
            'quant': 'per card',
            'accuracy': {'dataset': 'fleurs', 'split': 'test', 'method': 'speech synthesized, then recognized back'},
            'speed': {'accelerated': {'machine': machine, 'backend': 'gpu'}, 'cpu': {'machine': machine, 'backend': 'cpu'}},
        },
        'languageDetector': handy['languageDetector'],
        'models': [detector] + [model_entry(m['card'], m['quant'], [handy_lang(l) for l in m['languages']]) for m in models],
        'results': {},
    }
    for (card, quant), r in results.items():
        accuracy = {lang: {'error': max(ERROR_FLOOR, round(c['error'], 2)),
                           **({'ciLower': max(ERROR_FLOOR, round(c['ciLower'], 2))} if 'ciLower' in c else {})}
                    for lang, c in ((handy_lang(l), c) for l, c in r.get('accuracy', {}).items())}
        out['results'][f'{card}@{quant}'] = {'accuracy': accuracy, 'performance': dict(r.get('performance', {}))}
    pathlib.Path(path).write_text(json.dumps(out, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
