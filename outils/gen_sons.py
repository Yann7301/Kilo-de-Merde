#!/usr/bin/env python3
"""Génère les sons originaux de « Kilo de merde » (synthèse pure : aucun échantillon externe).
Usage : python3 gen_sons.py [dossier_de_sortie]   (nécessite numpy, scipy et ffmpeg)
Les fichiers .mp3 produits vont dans le dossier « sons » du jeu."""
import numpy as np, os, subprocess, sys
from scipy import signal
from scipy.io import wavfile

SR = 44100
rng = np.random.default_rng(7)
OUT = sys.argv[1] if len(sys.argv) > 1 else 'sons'
TMP = '/tmp/kdm_wav'
os.makedirs(OUT, exist_ok=True); os.makedirs(TMP, exist_ok=True)
TAU = 2 * np.pi

# ---------- outils ----------
def tt(d): return np.arange(int(SR * d)) / SR
def m2f(m): return 440.0 * 2 ** ((m - 69) / 12)
def _b(kind, fc, order=2): return signal.butter(order, np.clip(fc, 20, SR / 2 - 200) / (SR / 2), kind)
def lp(x, fc, o=2): b, a = _b('low', fc, o); return signal.lfilter(b, a, x)
def hp(x, fc, o=2): b, a = _b('high', fc, o); return signal.lfilter(b, a, x)
def bp(x, f1, f2, o=2):
    b, a = signal.butter(o, [np.clip(f1, 20, SR / 2 - 300) / (SR / 2), np.clip(f2, 40, SR / 2 - 200) / (SR / 2)], 'band'); return signal.lfilter(b, a, x)
def noise(n): return rng.standard_normal(n)
def env(n, att=.003, tau=.1):
    t = np.arange(n) / SR; return np.minimum(1, t / max(att, 1e-4)) * np.exp(-t / tau)
def fade(x, ms=3):
    n = int(SR * ms / 1000); x = x.copy(); x[:n] *= np.linspace(0, 1, n); x[-n:] *= np.linspace(1, 0, n); return x
def norm(x, peak=.7): return x / (np.max(np.abs(x)) + 1e-9) * peak
def osc(freq, d, kind='sine'):
    f = np.full(int(SR * d), float(freq)) if np.isscalar(freq) else np.asarray(freq, float)
    ph = TAU * np.cumsum(f) / SR
    if kind == 'sine': return np.sin(ph)
    if kind == 'tri': return 2 / np.pi * np.arcsin(np.sin(ph))
    if kind == 'square': return lp(np.sign(np.sin(ph)), 6000)
    if kind == 'saw': return lp(2 * ((ph / TAU) % 1) - 1, 6000)
def reverb(x, wet=.18, t60=.5):
    n = int(SR * t60); ir = lp(noise(n) * np.exp(-np.arange(n) / SR / (t60 / 6)), 5000); ir /= np.sqrt(np.sum(ir ** 2))
    y = signal.fftconvolve(x, ir); out = np.zeros(len(y)); out[:len(x)] += x * (1 - wet); out += y * wet; return out
def sweep_noise(d, f0, f1, q=1.2, segs=16):
    n = int(SR * d); nz = noise(n); out = np.zeros(n); hop = n // segs; win = np.hanning(2 * hop)
    for i in range(segs):
        fc = f0 * (f1 / f0) ** (i / (segs - 1)); bw = fc / q
        y = bp(nz, max(80, fc - bw / 2), fc + bw / 2); s = i * hop; seg = y[s:s + 2 * hop]
        out[s:s + len(seg)] += seg * win[:len(seg)]
    return out
def place(buf, sig, t0):
    s = int(SR * t0); e = min(len(buf), s + len(sig))
    if s < len(buf): buf[s:e] += sig[:e - s]
def pitch_mix(*parts):
    n = max(len(p[0]) + int(SR * p[1]) for p in parts); out = np.zeros(n)
    for sig, t0 in parts: place(out, sig, t0)
    return out
def save(name, x, mus=False):
    x = np.clip(x, -1, 1); wav = f'{TMP}/{name}.wav'
    wavfile.write(wav, SR, (x * 32767).astype(np.int16))
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', wav, '-ac', '1', '-b:a', '128k' if mus else '96k', f'{OUT}/{name}.mp3'], check=True)

# ---------- bruitages ----------
def s_card():
    a = bp(noise(int(SR * .07)), 2500, 7500) * env(int(SR * .07), .001, .018)
    b = bp(noise(int(SR * .05)), 3000, 8000) * env(int(SR * .05), .001, .012) * .6
    x = pitch_mix((a, 0), (b, .035)); return fade(norm(x, .6), 2)
def s_slap():
    n = int(SR * .26); t = tt(.26)
    thump = np.sin(TAU * np.cumsum(50 + 110 * np.exp(-t / .05)) / SR) * env(n, .001, .07)
    crack = lp(noise(n), 2200) * env(n, .001, .03)
    return fade(norm(thump * .9 + crack * .8, .75), 3)
def s_whoosh():
    d = .55; n = int(SR * d); t = np.arange(n) / SR
    x = sweep_noise(d, 400, 3200, 1.0, 14) * (np.sin(np.pi * t / d) ** 1.5); return fade(norm(x, .55), 8)
def s_plop():
    n = int(SR * .26); t = np.arange(n) / SR
    f = 90 + 360 * np.exp(-t / .045); x = np.sin(TAU * np.cumsum(f) / SR) * env(n, .002, .075)
    x += bp(noise(n), 700, 1800) * env(n, .001, .012) * .25; return fade(norm(x, .7), 3)
def s_tick():
    n = int(SR * .045); x = (np.sin(TAU * 2200 * tt(.045)) + .5 * np.sin(TAU * 1100 * tt(.045))) * env(n, .0005, .008); return fade(norm(x, .5), 1)
def s_bip():
    b = osc(1300, .09, 'square') * env(int(SR * .09), .002, .2); b = fade(b, 4)
    return norm(pitch_mix((b, 0), (b, .15)), .32)
def s_clic():
    n = int(SR * .03); x = np.sin(TAU * 950 * tt(.03)) * env(n, .0005, .006) + hp(noise(n), 3000) * env(n, .0003, .003) * .3
    return fade(norm(x, .4), 1)
def s_flush():
    d = 2.5; n = int(SR * d); t = np.arange(n) / SR
    amp = np.minimum(1, t / .15) * np.where(t < 1.6, 1, np.exp(-(t - 1.6) / .35)) * (1 + .22 * np.sin(TAU * 4.5 * t))
    rush = sweep_noise(d, 1600, 500, .7, 28) * amp
    rumble = lp(noise(n), 200) * amp * 2.2
    x = rush * .9 + rumble
    for k in range(9):    # glou-glou de fin
        t0 = 1.65 + k * .085 + rng.random() * .03; f = 130 + rng.random() * 130; dd = .13
        tt_ = np.arange(int(SR * dd)) / SR; b = np.sin(TAU * np.cumsum(f * (1 + .8 * tt_ / dd)) / SR) * env(int(SR * dd), .004, .05)
        place(x, b * .45, t0)
    x = lp(x, 7000); return fade(norm(x, .7), 20)
def s_win():
    notes = [72, 76, 79, 84]; out = np.zeros(int(SR * 1.8))
    for i, m in enumerate(notes):
        f = m2f(m); d = .5 if i < 3 else 1.1; t = tt(d)
        x = (osc(f, d, 'tri') + .35 * osc(2 * f, d, 'sine')) * env(len(t), .004, .22 if i < 3 else .5); place(out, x * .7, i * .13)
    for m in (72, 76, 79, 84):   # accord final
        f = m2f(m) * 1.0; t = tt(1.1); place(out, osc(f, 1.1, 'tri') * env(len(t), .01, .6) * .22, .39)
    return fade(norm(reverb(out, .22, .6), .7), 10)
def s_lose():
    notes = [(67, .34), (66, .34), (65, .34), (63, 1.0)]; out = np.zeros(int(SR * 2.4)); t0 = 0
    for i, (m, d) in enumerate(notes):
        n = int(SR * d); t = np.arange(n) / SR; f0 = m2f(m)
        f = f0 * (1 + .012 * np.sin(TAU * 6 * t)) * (2 ** (-(t / d) ** 2 * (3 / 12) if i == 3 else 0))
        x = osc(f, d, 'saw'); cut = 500 + 1800 * np.sin(np.pi * np.minimum(1, t / (d * .9))) ** 1.0
        y = np.zeros(n); seg = 512
        for s in range(0, n, seg): y[s:s + seg] = lp(x[s:s + seg], float(np.mean(cut[s:s + seg])), 1)
        a = np.minimum(1, t / .03) * np.where(t > d * .8, np.exp(-(t - d * .8) / (.12 if i == 3 else .05)), 1)
        place(out, y * a * .8, t0); t0 += d * (.98 if i < 3 else 1)
    return fade(norm(lp(out, 5000), .4), 10)
def s_level():
    out = np.zeros(int(SR * 1.7)); notes = [67, 72, 76, 79, 84]
    for i, m in enumerate(notes):
        f = m2f(m); t = tt(.35); x = (osc(f, .35, 'tri') + .3 * osc(f, .35, 'square')) * env(len(t), .004, .12); place(out, x * .6, i * .1)
    for m in (72, 76, 79, 84):
        t = tt(1.1); place(out, (osc(m2f(m), 1.1, 'tri') + .25 * osc(m2f(m), 1.1, 'square')) * env(len(t), .01, .5) * .2, .5)
    return fade(norm(reverb(out, .2, .55), .7), 10)

# ---------- musiques (boucles sans coupure : les notes qui dépassent reviennent au début) ----------
def add_wrap(buf, sig, start):
    n = len(buf); idx = (int(start) + np.arange(len(sig))) % n; np.add.at(buf, idx, sig)
def n_pluck(m, d, v):
    f = m2f(m); t = tt(d); x = np.sin(TAU * f * t) + .5 * np.sin(TAU * 2 * f * t) * np.exp(-t / .08) + .25 * np.sin(TAU * 3 * f * t) * np.exp(-t / .05)
    return fade(x * np.exp(-t / (d * .45)) * v, 2)
def n_bass(m, d, v):
    f = m2f(m); t = tt(d); x = np.sin(TAU * f * t) + .4 * lp(osc(f, d, 'saw'), 700)
    return fade(x * np.minimum(1, t / .006) * np.exp(-t / (d * .8)) * v, 3)
def n_lead(m, d, v):
    f = m2f(m); t = tt(d); vib = 1 + .006 * np.sin(TAU * 5.5 * t) * np.minimum(1, t / .15)
    x = lp(osc(f * vib, d, 'square'), 3200) * .8 + .2 * osc(f * vib, d, 'tri')
    return fade(x * np.minimum(1, t / .008) * np.exp(-t / (d * 1.2)) * v, 4)
def kick(v=.9):
    n = int(SR * .3); t = np.arange(n) / SR; f = 42 + 90 * np.exp(-t / .035)
    return np.sin(TAU * np.cumsum(f) / SR) * np.exp(-t / .11) * v
def snare(v=.5):
    n = int(SR * .22); t = np.arange(n) / SR
    return (bp(noise(n), 1200, 7000) * np.exp(-t / .07) + .5 * np.sin(TAU * 190 * t) * np.exp(-t / .05)) * v
def hat(v=.2):
    n = int(SR * .06); return hp(noise(n), 7000) * np.exp(-np.arange(n) / SR / .014) * v
def render_track(bpm, bars, chords, roots, bass_pat, stab_idx, melody, lead_from, drums, bass_dur, lead_dur, vel):
    eighth = 60 / bpm / 2; L = int(SR * eighth * 8 * bars); buf = np.zeros(L)
    for b in range(bars):
        c = b % len(chords); t0 = b * 8 * eighth
        for i in range(8):
            t = t0 + i * eighth; s = int(SR * t)
            if i in stab_idx:
                for m in chords[c]: add_wrap(buf, n_pluck(m, eighth * .9, vel['stab']), s)
            for (idx, off) in bass_pat:
                if idx == i: add_wrap(buf, n_bass(roots[c] + off, bass_dur, vel['bass']), s)
            if drums['kick'](i, b): add_wrap(buf, kick(vel['kick']), s)
            if drums['snare'](i, b): add_wrap(buf, snare(vel['snare']), s)
            if drums['hat'](i, b): add_wrap(buf, hat(vel['hat'] * (1.4 if i % 2 == 0 else 1)), s)
            ml = melody(b)[i] if b >= lead_from else None
            if ml: add_wrap(buf, n_lead(ml, lead_dur, vel['lead']), s)
    return buf
def finish_music(buf, peak=.8):
    buf = lp(buf, 9500, 2); buf -= np.mean(buf); return norm(buf, peak)

def m_menu():
    chords = [[57, 60, 64], [57, 60, 65], [55, 60, 64], [55, 59, 62]]; roots = [45, 41, 48, 43]
    A = [[76, 0, 72, 0, 69, 72, 76, 0], [77, 0, 74, 0, 69, 72, 74, 0], [76, 0, 72, 76, 79, 0, 76, 72], [74, 0, 71, 74, 79, 0, 74, 71]]
    B = [[81, 0, 79, 76, 72, 0, 76, 0], [77, 0, 81, 77, 74, 0, 72, 0], [79, 76, 72, 76, 79, 0, 84, 0], [83, 0, 79, 74, 71, 0, 74, 0]]
    mel = lambda b: [x or None for x in (A if (b // 4) % 2 == 0 else B)[b % 4]]
    dr = {'kick': lambda i, b: i in (0, 4), 'snare': lambda i, b: i in (2, 6) and b % 2 == 1, 'hat': lambda i, b: True}
    buf = render_track(96, 16, chords, roots, [(0, 0), (3, 0), (4, 7), (6, 0)], (1, 3, 5, 7), mel, 0, dr, .3, .26,
                       {'stab': .2, 'bass': .55, 'kick': .55, 'snare': .22, 'hat': .07, 'lead': .26})
    return finish_music(buf, .8)
def m_jeu():
    chords = [[62, 65, 69], [58, 62, 65], [60, 65, 69], [60, 64, 67]]; roots = [50, 46, 53, 48]
    arp = [[74, 77, 81, 77, 74, 77, 81, 77], [74, 77, 82, 77, 74, 77, 82, 77], [72, 77, 81, 77, 72, 77, 81, 77], [72, 76, 79, 76, 72, 76, 79, 84]]
    mel = lambda b: arp[b % 4]
    dr = {'kick': lambda i, b: i in (0, 4) or (i == 7 and b % 2 == 1), 'snare': lambda i, b: i in (2, 6), 'hat': lambda i, b: True}
    buf = render_track(124, 16, chords, roots, [(0, 0), (1, 0), (2, 12), (3, 0), (4, 0), (5, 0), (6, 12), (7, 7)], (3, 7), mel, 8, dr, .2, .15,
                       {'stab': .17, 'bass': .5, 'kick': .6, 'snare': .27, 'hat': .08, 'lead': .2})
    return finish_music(buf, .8)

if __name__ == '__main__':
    for name, fn in [('card', s_card), ('slap', s_slap), ('whoosh', s_whoosh), ('plop', s_plop), ('tick', s_tick), ('bip', s_bip),
                     ('clic', s_clic), ('flush', s_flush), ('win', s_win), ('lose', s_lose), ('level', s_level)]:
        save(name, fn()); print('ok', name)
    save('musique_menu', m_menu(), True); print('ok musique_menu')
    save('musique_jeu', m_jeu(), True); print('ok musique_jeu')
