"""FLEURS test-split sentences, the text every speech model is graded on (spec §8): a fixed, deterministic sample per
language, the same for every model. The test TSVs come from the Hugging Face dataset google/fleurs (column 2 is the raw
transcription) and are cached under ~/.cache/sokuji-native-tests/fleurs/."""
import pathlib
import random
import urllib.request

CACHE = pathlib.Path.home() / '.cache' / 'sokuji-native-tests' / 'fleurs'

# ISO 639-1 (or -3 where the app uses it) → the FLEURS configuration of that language.
FLEURS_CODE = {
    'af': 'af_za', 'am': 'am_et', 'ar': 'ar_eg', 'as': 'as_in', 'az': 'az_az', 'be': 'be_by', 'bg': 'bg_bg', 'bn': 'bn_in',
    'bs': 'bs_ba', 'ca': 'ca_es', 'cs': 'cs_cz', 'cy': 'cy_gb', 'da': 'da_dk', 'de': 'de_de', 'el': 'el_gr',
    'en': 'en_us', 'es': 'es_419', 'et': 'et_ee', 'fa': 'fa_ir', 'fi': 'fi_fi', 'fil': 'fil_ph', 'tl': 'fil_ph', 'fr': 'fr_fr',
    'ga': 'ga_ie', 'gl': 'gl_es', 'gu': 'gu_in', 'he': 'he_il', 'hi': 'hi_in', 'hr': 'hr_hr', 'hu': 'hu_hu',
    'hy': 'hy_am', 'id': 'id_id', 'is': 'is_is', 'it': 'it_it', 'ja': 'ja_jp', 'jv': 'jv_id', 'ka': 'ka_ge',
    'kk': 'kk_kz', 'km': 'km_kh', 'kn': 'kn_in', 'ko': 'ko_kr', 'lb': 'lb_lu', 'lo': 'lo_la', 'lt': 'lt_lt',
    'lv': 'lv_lv', 'mi': 'mi_nz', 'mk': 'mk_mk', 'ml': 'ml_in', 'mn': 'mn_mn', 'mr': 'mr_in', 'ms': 'ms_my', 'mt': 'mt_mt',
    'my': 'my_mm', 'nb': 'nb_no', 'no': 'nb_no', 'ne': 'ne_np', 'nl': 'nl_nl', 'pa': 'pa_in', 'pl': 'pl_pl',
    'ps': 'ps_af', 'pt': 'pt_br', 'ro': 'ro_ro', 'ru': 'ru_ru', 'sd': 'sd_in', 'sk': 'sk_sk', 'sl': 'sl_si', 'sn': 'sn_zw', 'sr': 'sr_rs', 'sv': 'sv_se',
    'sw': 'sw_ke', 'ta': 'ta_in', 'te': 'te_in', 'th': 'th_th', 'tr': 'tr_tr', 'uk': 'uk_ua', 'ur': 'ur_pk',
    'uz': 'uz_uz', 'vi': 'vi_vn', 'yo': 'yo_ng', 'yue': 'yue_hant_hk', 'zh': 'cmn_hans_cn',
}


def tsv_for(lang: str) -> pathlib.Path:
    """The cached test TSV of `lang`, fetched once."""
    code = FLEURS_CODE[lang]
    path = CACHE / f'{code}-test.tsv'
    if not path.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        url = f'https://huggingface.co/datasets/google/fleurs/resolve/main/data/{code}/test.tsv'
        tmp = path.with_suffix('.part')
        with urllib.request.urlopen(url) as r, open(tmp, 'wb') as f:
            f.write(r.read())
        tmp.rename(path)
    return path


def sample_sentences(lang: str, n: int = 20, seed: int = 2026, tsv_path=None, max_chars: int = 200, min_chars: int = 0) -> list:
    """`n` distinct FLEURS test sentences of `lang`, `min_chars` to `max_chars` long, the same ones on every call."""
    rows = {}
    for line in pathlib.Path(tsv_path or tsv_for(lang)).read_text(encoding='utf-8').splitlines():
        cols = line.split('\t')
        if len(cols) < 3:
            continue
        text = cols[2].strip()
        if text and min_chars <= len(text) <= max_chars:
            rows.setdefault(text, int(cols[0]) if cols[0].isdigit() else 0)
    ordered = sorted(rows, key=lambda t: (rows[t], t))
    return random.Random(f'{seed}:{lang}').sample(ordered, min(n, len(ordered)))
