// الإدخال الصوتي بالعربي عبر Web Speech API المدمجة في المتصفح
// (Chrome وEdge وSafari على الجوال والكمبيوتر). لا يُرسل النص تلقائياً: يظهر في الخانة لتراجعه.

export function startVoice({ button, input, onText, onState, lang = 'ar-SA' }) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) return { supported: false };

  let rec = null;
  let listening = false;
  let base = '';

  function setListening(on) {
    listening = on;
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
    button.title = on ? 'إيقاف الاستماع' : 'تحدّث بدل الكتابة';
    onState?.(on);
  }

  function start() {
    rec = new Recognition();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;
    base = input.value ? `${input.value.replace(/\s+$/, '')} ` : '';

    rec.onresult = (e) => {
      let finalText = '';
      let interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) finalText += t; else interim += t;
      }
      input.value = (base + finalText + interim).replace(/\s{2,}/g, ' ');
      onText?.(input.value);
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        alert('اسمح للموقع باستخدام الميكروفون من إعدادات المتصفح حتى يعمل الإدخال الصوتي.');
      } else if (e.error === 'network') {
        alert('الإدخال الصوتي يحتاج اتصالاً بالإنترنت.');
      }
    };
    rec.onend = () => { setListening(false); input.focus(); };
    try {
      rec.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  }

  function stop() { rec?.stop(); }

  button.addEventListener('click', () => (listening ? stop() : start()));

  return { supported: true, stop, get listening() { return listening; } };
}
