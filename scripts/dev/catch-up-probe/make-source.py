# Builds the ~87 s Japanese source: the 8 ja clips, three passes in different orders, 0.8 s gaps. 24 kHz mono PCM16.
import wave, sys, numpy as np, json
D='scripts/dev/wire-probe/assets/ja/'
names=['book','cafe','dinner','door','meeting','train','umbrella','wait']
orders=[names, names[3:]+names[:3], names[::-1]]
def load(n):
    w=wave.open(D+n+'.wav'); x=np.frombuffer(w.readframes(w.getnframes()),dtype=np.int16).astype(np.float64)
    r=w.getframerate(); t=np.arange(int(len(x)*24000/r))*r/24000
    return np.interp(t,np.arange(len(x)),x)
gap=np.zeros(int(.8*24000)); parts=[np.zeros(int(.5*24000))]; marks=[]; at=.5
for o in orders:
    for n in o:
        x=load(n); marks.append((n,round(at,2),round(at+len(x)/24000,2))); parts+= [x,gap]; at+=len(x)/24000+.8
pcm=np.concatenate(parts).astype(np.int16)
out=sys.argv[1]
w=wave.open(out,'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000); w.writeframes(pcm.tobytes()); w.close()
# VAD: 20 ms frames, RMS > 0.01 full-scale; merge gaps < 400 ms
f=480; n=len(pcm)//f; rms=np.array([np.sqrt(np.mean((pcm[i*f:(i+1)*f].astype(float)/32768)**2)) for i in range(n)])
act=rms>0.01; segs=[]; s=None
for i,a in enumerate(act):
    if a and s is None: s=i
    if not a and s is not None: segs.append([s*.02,i*.02]); s=None
if s is not None: segs.append([s*.02,n*.02])
m=[]
for a,b in segs:
    if m and a-m[-1][1]<0.4: m[-1][1]=b
    else: m.append([a,b])
with open(out.replace('.wav','.vad.json'),'w') as fh: json.dump({'duration':len(pcm)/24000,'vad':[[round(a,2),round(b,2)] for a,b in m],'clips':marks},fh)
print(len(pcm)/24000,len(m))
