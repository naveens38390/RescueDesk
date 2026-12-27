// Reply templates (en, hinglish, hi, ta) + the output guard.
// Tamil and Hindi wording is a first draft and needs native-speaker review before a real launch.
import { istDateStr, addDays } from './ist.js';

export const LANGS = ['en', 'hinglish', 'hi', 'ta'];

const SLOT = {
  en: { morning: 'morning', afternoon: 'afternoon', evening: 'evening' },
  hinglish: { morning: 'subah', afternoon: 'dopahar', evening: 'shaam' },
  hi: { morning: 'सुबह', afternoon: 'दोपहर', evening: 'शाम' },
  ta: { morning: 'காலை', afternoon: 'மதியம்', evening: 'மாலை' },
};
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayLabel = (date, weekday) => {
  const [, m, d] = date.split('-').map(Number);
  return `${WD[weekday]} ${d} ${MON[m - 1]}`;
};
export const slotName = (lang, slot) => SLOT[lang]?.[slot] || slot;

/** Options shown when the requested date is not possible, e.g. "Tue 22 Dec, Wed 23 Dec". */
export function optionsText(allowed) {
  return allowed.map((a) => dayLabel(a.date, a.weekday)).join(', ');
}

const T = {
  first_not_reachable: {
    en: (v) => `Hi ${v.name}, this is Dellivery about your ${v.brand} order (${v.item}). Our delivery partner could not reach you today. When should we try again? You can reply like "tomorrow evening".`,
    hinglish: (v) => `Namaste ${v.name}, Dellivery se. Aapke ${v.brand} order (${v.item}) ke liye delivery partner aap tak nahi pahunch paya. Hum dobara kab try karein? Jaise "kal shaam".`,
    hi: (v) => `नमस्ते ${v.name}, Dellivery की ओर से। आपके ${v.brand} ऑर्डर (${v.item}) के लिए डिलीवरी पार्टनर आप तक नहीं पहुँच पाया। हम दोबारा कब कोशिश करें? जैसे "कल शाम"।`,
    ta: (v) => `வணக்கம் ${v.name}, Dellivery சார்பாக. உங்கள் ${v.brand} ஆர்டர் (${v.item}) டெலிவரி செய்ய முடியவில்லை. மீண்டும் எப்போது முயற்சிக்கலாம்? உதாரணம்: "நாளை மாலை".`,
  },
  first_future: {
    en: (v) => `Hi ${v.name}, this is Dellivery about your ${v.brand} order (${v.item}). We understand you asked for a later delivery. Which day and time suits you (morning, afternoon or evening)?`,
    hinglish: (v) => `Namaste ${v.name}, Dellivery se. Aapke ${v.brand} order (${v.item}) ki delivery aapne baad mein maangi thi. Kaunsa din aur samay theek rahega (subah, dopahar ya shaam)?`,
    hi: (v) => `नमस्ते ${v.name}, Dellivery की ओर से। आपके ${v.brand} ऑर्डर (${v.item}) की डिलीवरी आपने बाद में माँगी थी। कौन सा दिन और समय ठीक रहेगा (सुबह, दोपहर या शाम)?`,
    ta: (v) => `வணக்கம் ${v.name}, Dellivery சார்பாக. உங்கள் ${v.brand} ஆர்டர் (${v.item}) பின்னர் டெலிவரி செய்ய கேட்டிருந்தீர்கள். எந்த நாள், எந்த நேரம் (காலை, மதியம், மாலை) சரியாக இருக்கும்?`,
  },
  first_address: {
    en: (v) => `Hi ${v.name}, this is Dellivery about your ${v.brand} order (${v.item}). The courier could not find your address. Please send the house/flat number, a nearby landmark and the 6-digit pincode.`,
    hinglish: (v) => `Namaste ${v.name}, Dellivery se. Aapke ${v.brand} order (${v.item}) ka address courier ko nahi mila. Kripya ghar/flat number, paas ka landmark aur 6 digit pincode bhejiye.`,
    hi: (v) => `नमस्ते ${v.name}, Dellivery की ओर से। आपके ${v.brand} ऑर्डर (${v.item}) का पता कूरियर को नहीं मिला। कृपया घर/फ्लैट नंबर, पास का लैंडमार्क और 6 अंकों का पिनकोड भेजें।`,
    ta: (v) => `வணக்கம் ${v.name}, Dellivery சார்பாக. உங்கள் ${v.brand} ஆர்டர் (${v.item}) முகவரியை கூரியரால் கண்டுபிடிக்க முடியவில்லை. வீட்டு எண், அருகிலுள்ள அடையாளம், 6 இலக்க பின்கோடு அனுப்பவும்.`,
  },
  first_cod: {
    en: (v) => `Hi ${v.name}, this is Dellivery about your ${v.brand} order (${v.item}). Cash was not available at delivery. You can pay online instead; we will send a payment link. Would you like that?`,
    hinglish: (v) => `Namaste ${v.name}, Dellivery se. Aapke ${v.brand} order (${v.item}) ki delivery par cash nahi tha. Aap online pay kar sakte hain, hum payment link bhej denge. Kya aap chahenge?`,
    hi: (v) => `नमस्ते ${v.name}, Dellivery की ओर से। आपके ${v.brand} ऑर्डर (${v.item}) की डिलीवरी पर नकद उपलब्ध नहीं था। आप ऑनलाइन भुगतान कर सकते हैं, हम पेमेंट लिंक भेज देंगे। क्या आप चाहेंगे?`,
    ta: (v) => `வணக்கம் ${v.name}, Dellivery சார்பாக. உங்கள் ${v.brand} ஆர்டர் (${v.item}) டெலிவரியின் போது பணம் இல்லை. ஆன்லைனில் செலுத்தலாம்; நாங்கள் பணம் செலுத்தும் லிங்க் அனுப்புவோம். வேண்டுமா?`,
  },
  first_refused: {
    en: (v) => `Hi ${v.name}, this is Dellivery about your ${v.brand} order (${v.item}). The delivery was refused at the door. Would you still like to receive it? If so, tell us a day and time; otherwise we will return it.`,
    hinglish: (v) => `Namaste ${v.name}, Dellivery se. Aapke ${v.brand} order (${v.item}) ki delivery darwaze par mana ho gayi. Kya aap ise lena chahenge? Haan to din aur samay batayein, warna hum ise wapas bhej denge.`,
    hi: (v) => `नमस्ते ${v.name}, Dellivery की ओर से। आपके ${v.brand} ऑर्डर (${v.item}) की डिलीवरी दरवाज़े पर मना कर दी गई। क्या आप इसे लेना चाहेंगे? हाँ तो दिन और समय बताएँ, नहीं तो हम इसे वापस भेज देंगे।`,
    ta: (v) => `வணக்கம் ${v.name}, Dellivery சார்பாக. உங்கள் ${v.brand} ஆர்டர் (${v.item}) வாசலில் மறுக்கப்பட்டது. இதைப் பெற விரும்புகிறீர்களா? ஆம் எனில் நாள், நேரம் சொல்லுங்கள்; இல்லையெனில் திருப்பி அனுப்புவோம்.`,
  },
  reminder: {
    en: (v) => `Hi ${v.name}, a quick reminder about your ${v.brand} order (${v.item}). Reply with a day and time (morning, afternoon or evening) and we will arrange a new delivery attempt.`,
    hinglish: (v) => `Namaste ${v.name}, aapke ${v.brand} order (${v.item}) ka ek chhota reminder. Din aur samay (subah, dopahar ya shaam) bata dijiye, hum nayi delivery arrange kar denge.`,
    hi: (v) => `नमस्ते ${v.name}, आपके ${v.brand} ऑर्डर (${v.item}) के बारे में एक छोटा रिमाइंडर। दिन और समय (सुबह, दोपहर या शाम) बताइए, हम नई डिलीवरी तय कर देंगे।`,
    ta: (v) => `வணக்கம் ${v.name}, உங்கள் ${v.brand} ஆர்டர் (${v.item}) பற்றிய நினைவூட்டல். நாள், நேரம் (காலை, மதியம், மாலை) சொல்லுங்கள்; புதிய டெலிவரி ஏற்பாடு செய்கிறோம்.`,
  },
  ask_slot: {
    chips: { en: ['Tomorrow morning', 'Tomorrow evening'], hinglish: ['Kal subah', 'Kal shaam'], hi: ['कल सुबह', 'कल शाम'], ta: ['நாளை காலை', 'நாளை மாலை'] },
    en: () => 'Sure. Which day and time suits you: morning, afternoon or evening?',
    hinglish: () => 'Zaroor. Kaunsa din aur samay theek rahega: subah, dopahar ya shaam?',
    hi: () => 'ज़रूर। कौन सा दिन और समय ठीक रहेगा: सुबह, दोपहर या शाम?',
    ta: () => 'சரி. எந்த நாள், எந்த நேரம் வசதி: காலை, மதியம் அல்லது மாலை?',
  },
  ask_day: {
    en: (v) => `Got it, ${v.slot}. Which day: today, tomorrow or the day after?`,
    hinglish: (v) => `Theek hai, ${v.slot}. Kaunsa din: aaj, kal ya parso?`,
    hi: (v) => `ठीक है, ${v.slot}। कौन सा दिन: आज, कल या परसों?`,
    ta: (v) => `சரி, ${v.slot}. எந்த நாள்: இன்று, நாளை அல்லது நாளை மறுநாள்?`,
  },
  ask_slot_for_day: {
    en: (v) => `${v.day}. What time: morning, afternoon or evening?`,
    hinglish: (v) => `${v.day}. Kis samay: subah, dopahar ya shaam?`,
    hi: (v) => `${v.day}। किस समय: सुबह, दोपहर या शाम?`,
    ta: (v) => `${v.day}. எந்த நேரம்: காலை, மதியம் அல்லது மாலை?`,
  },
  confirm_slot: {
    chips: { en: ['Yes, correct', 'No'], hinglish: ['Haan sahi hai', 'Nahi'], hi: ['हाँ, सही है', 'नहीं'], ta: ['ஆம், சரி', 'இல்லை'] },
    en: (v) => `Delivery on ${v.day}, ${v.slot}. Is that correct?`,
    hinglish: (v) => `Delivery ${v.day}, ${v.slot} ko. Kya yeh sahi hai?`,
    hi: (v) => `डिलीवरी ${v.day}, ${v.slot} को। क्या यह सही है?`,
    ta: (v) => `டெலிவரி ${v.day}, ${v.slot}. இது சரியா?`,
  },
  bad_date: {
    en: (v) => `Sorry, we can't deliver then (${v.why}). We can try on: ${v.options}. Which day and time would you like?`,
    hinglish: (v) => `Maaf kijiye, us samay delivery nahi ho sakti (${v.why}). Hum in dinon par try kar sakte hain: ${v.options}. Kaunsa din aur samay chahiye?`,
    hi: (v) => `क्षमा करें, उस समय डिलीवरी नहीं हो सकती (${v.why})। हम इन दिनों कोशिश कर सकते हैं: ${v.options}। कौन सा दिन और समय चाहिए?`,
    ta: (v) => `மன்னிக்கவும், அந்த நேரத்தில் டெலிவரி முடியாது (${v.why}). இந்த நாட்களில் முயற்சிக்கலாம்: ${v.options}. எந்த நாள், நேரம் வேண்டும்?`,
  },
  why_sunday: { en: () => 'Sundays are not available', hinglish: () => 'Ravivaar ko delivery nahi hoti', hi: () => 'रविवार को डिलीवरी नहीं होती', ta: () => 'ஞாயிற்றுக்கிழமை டெலிவரி இல்லை' },
  why_window: { en: () => 'we can book only up to 3 days ahead', hinglish: () => 'hum sirf 3 din aage tak book kar sakte hain', hi: () => 'हम केवल 3 दिन आगे तक बुक कर सकते हैं', ta: () => 'அதிகபட்சம் 3 நாட்கள் முன்பு வரை மட்டுமே பதிவு செய்ய முடியும்' },
  why_passed: { en: () => 'that time has already passed today', hinglish: () => 'aaj ka woh samay nikal chuka hai', hi: () => 'आज वह समय निकल चुका है', ta: () => 'இன்று அந்த நேரம் முடிந்துவிட்டது' },
  ask_address: {
    en: () => 'Please send the house/flat number, a nearby landmark and the 6-digit pincode.',
    hinglish: () => 'Kripya ghar/flat number, paas ka landmark aur 6 digit pincode bhejiye.',
    hi: () => 'कृपया घर/फ्लैट नंबर, पास का लैंडमार्क और 6 अंकों का पिनकोड भेजें।',
    ta: () => 'வீட்டு/பிளாட் எண், அருகிலுள்ள அடையாளம், 6 இலக்க பின்கோடு அனுப்பவும்.',
  },
  ask_house: {
    en: () => 'The house or flat number is missing. Could you send it with the full address?',
    hinglish: () => 'Ghar ya flat number missing hai. Kripya poore address ke saath bhejiye.',
    hi: () => 'घर या फ्लैट नंबर नहीं है। कृपया पूरे पते के साथ भेजें।',
    ta: () => 'வீடு அல்லது பிளாட் எண் இல்லை. முழு முகவரியுடன் அனுப்பவும்.',
  },
  ask_landmark: {
    en: () => 'Thanks. Is there a landmark nearby (for example a shop, temple or school)?',
    hinglish: () => 'Shukriya. Paas mein koi landmark hai (jaise dukaan, mandir ya school)?',
    hi: () => 'धन्यवाद। पास में कोई लैंडमार्क है (जैसे दुकान, मंदिर या स्कूल)?',
    ta: () => 'நன்றி. அருகில் ஏதேனும் அடையாளம் உள்ளதா (கடை, கோயில், பள்ளி)?',
  },
  bad_pincode: {
    en: (v) => `The pincode ${v.pin} does not look right; it must be 6 digits. Could you check and send it again?`,
    hinglish: (v) => `Pincode ${v.pin} sahi nahi lag raha; yeh 6 digit ka hona chahiye. Kripya dobara bhejiye.`,
    hi: (v) => `पिनकोड ${v.pin} सही नहीं लग रहा; यह 6 अंकों का होना चाहिए। कृपया दोबारा भेजें।`,
    ta: (v) => `பின்கோடு ${v.pin} சரியாக இல்லை; அது 6 இலக்கமாக இருக்க வேண்டும். மீண்டும் அனுப்பவும்.`,
  },
  ask_pincode: {
    en: () => 'Please also send the 6-digit pincode.',
    hinglish: () => 'Kripya 6 digit pincode bhi bhejiye.',
    hi: () => 'कृपया 6 अंकों का पिनकोड भी भेजें।',
    ta: () => '6 இலக்க பின்கோடையும் அனுப்பவும்.',
  },
  pin_unserviceable: {
    en: (v) => `Unfortunately we do not deliver to pincode ${v.pin}. Could you check it, or send another delivery pincode?`,
    hinglish: (v) => `Maaf kijiye, hum pincode ${v.pin} par delivery nahi karte. Kripya check karein ya doosra pincode bhejiye.`,
    hi: (v) => `क्षमा करें, हम पिनकोड ${v.pin} पर डिलीवरी नहीं करते। कृपया जाँचें या दूसरा पिनकोड भेजें।`,
    ta: (v) => `மன்னிக்கவும், பின்கோடு ${v.pin} க்கு டெலிவரி இல்லை. சரிபார்க்கவும் அல்லது வேறு பின்கோடு அனுப்பவும்.`,
  },
  confirm_address: {
    chips: { en: ['Yes, correct', 'No'], hinglish: ['Haan sahi hai', 'Nahi'], hi: ['हाँ, सही है', 'नहीं'], ta: ['ஆம், சரி', 'இல்லை'] },
    en: (v) => `Your address: ${v.line1}, near ${v.landmark}, pincode ${v.pin}. Is that correct?`,
    hinglish: (v) => `Aapka address: ${v.line1}, ${v.landmark} ke paas, pincode ${v.pin}. Kya yeh sahi hai?`,
    hi: (v) => `आपका पता: ${v.line1}, ${v.landmark} के पास, पिनकोड ${v.pin}। क्या यह सही है?`,
    ta: (v) => `உங்கள் முகவரி: ${v.line1}, ${v.landmark} அருகில், பின்கோடு ${v.pin}. இது சரியா?`,
  },
  address_done: {
    en: () => 'Thank you, your address is updated. Which day and time (morning, afternoon or evening) should we deliver?',
    hinglish: () => 'Shukriya, aapka address update ho gaya. Kaunsa din aur samay (subah, dopahar ya shaam) theek rahega?',
    hi: () => 'धन्यवाद, आपका पता अपडेट हो गया। कौन सा दिन और समय (सुबह, दोपहर या शाम) ठीक रहेगा?',
    ta: () => 'நன்றி, உங்கள் முகவரி புதுப்பிக்கப்பட்டது. எந்த நாள், நேரம் (காலை, மதியம், மாலை) டெலிவரி செய்யலாம்?',
  },
  reattempt_done: {
    en: (v) => `Done. We have scheduled a new delivery attempt on ${v.day}, ${v.slot}. Please keep your phone on. Thank you!`,
    hinglish: (v) => `Ho gaya. Nayi delivery ${v.day}, ${v.slot} ko schedule ho gayi hai. Kripya phone chalu rakhiye. Shukriya!`,
    hi: (v) => `हो गया। नई डिलीवरी ${v.day}, ${v.slot} को तय हो गई है। कृपया फ़ोन चालू रखें। धन्यवाद!`,
    ta: (v) => `முடிந்தது. புதிய டெலிவரி ${v.day}, ${v.slot} அன்று திட்டமிடப்பட்டது. தயவுசெய்து தொலைபேசியை ஆன் வைத்திருக்கவும். நன்றி!`,
  },
  confirm_prepaid: {
    chips: { en: ['Yes, correct', 'No'], hinglish: ['Haan sahi hai', 'Nahi'], hi: ['हाँ, सही है', 'नहीं'], ta: ['ஆம், சரி', 'இல்லை'] },
    en: () => 'You can pay the same order amount online instead of cash. We will send you a payment link. Shall I switch your order to online payment?',
    hinglish: () => 'Aap cash ki jagah usi amount ko online pay kar sakte hain. Hum aapko payment link bhejenge. Kya main order ko online payment par kar dun?',
    hi: () => 'आप नकद की जगह उतनी ही राशि ऑनलाइन चुका सकते हैं। हम आपको पेमेंट लिंक भेजेंगे। क्या मैं ऑर्डर को ऑनलाइन भुगतान पर कर दूँ?',
    ta: () => 'பணத்திற்குப் பதிலாக அதே தொகையை ஆன்லைனில் செலுத்தலாம். பணம் செலுத்தும் லிங்க் அனுப்புவோம். ஆர்டரை ஆன்லைன் பணம் செலுத்தலுக்கு மாற்றட்டுமா?',
  },
  prepaid_done: {
    en: () => 'Done. Your order is now set to online payment and Dellivery will send you the payment link shortly. Which day and time should we deliver (morning, afternoon or evening)?',
    hinglish: () => 'Ho gaya. Aapka order ab online payment par hai aur Dellivery jaldi hi payment link bhejega. Delivery kaunse din aur samay chahiye (subah, dopahar ya shaam)?',
    hi: () => 'हो गया। आपका ऑर्डर अब ऑनलाइन भुगतान पर है और Dellivery जल्द ही पेमेंट लिंक भेजेगा। डिलीवरी किस दिन और समय चाहिए (सुबह, दोपहर या शाम)?',
    ta: () => 'முடிந்தது. உங்கள் ஆர்டர் ஆன்லைன் பணம் செலுத்தலுக்கு மாற்றப்பட்டது; Dellivery விரைவில் லிங்க் அனுப்பும். எந்த நாள், நேரம் டெலிவரி வேண்டும் (காலை, மதியம், மாலை)?',
  },
  confirm_rto: {
    chips: { en: ['Yes, correct', 'No'], hinglish: ['Haan sahi hai', 'Nahi'], hi: ['हाँ, सही है', 'नहीं'], ta: ['ஆம், சரி', 'இல்லை'] },
    en: () => 'Understood. Shall I cancel this delivery and send the order back to the seller?',
    hinglish: () => 'Samajh gaya. Kya main yeh delivery cancel karke order seller ko wapas bhej dun?',
    hi: () => 'समझ गया। क्या मैं यह डिलीवरी रद्द करके ऑर्डर विक्रेता को वापस भेज दूँ?',
    ta: () => 'புரிந்தது. இந்த டெலிவரியை ரத்து செய்து ஆர்டரை விற்பனையாளருக்குத் திருப்பி அனுப்பட்டுமா?',
  },
  rto_done: {
    en: () => 'Done. The delivery is cancelled and the order will go back to the seller. Thank you for letting us know.',
    hinglish: () => 'Ho gaya. Delivery cancel ho gayi hai aur order seller ko wapas jayega. Bataane ke liye shukriya.',
    hi: () => 'हो गया। डिलीवरी रद्द हो गई है और ऑर्डर विक्रेता को वापस जाएगा। बताने के लिए धन्यवाद।',
    ta: () => 'முடிந்தது. டெலிவரி ரத்து செய்யப்பட்டது; ஆர்டர் விற்பனையாளருக்குத் திரும்பும். தெரிவித்ததற்கு நன்றி.',
  },
  declined: {
    en: () => 'No problem. Tell me what you would like instead: a new day and time, a different address, or cancelling the delivery.',
    hinglish: () => 'Koi baat nahi. Bataiye aap kya chahte hain: naya din aur samay, doosra address, ya delivery cancel.',
    hi: () => 'कोई बात नहीं। बताइए आप क्या चाहते हैं: नया दिन और समय, दूसरा पता, या डिलीवरी रद्द।',
    ta: () => 'பரவாயில்லை. நீங்கள் என்ன விரும்புகிறீர்கள்: புதிய நாள், நேரம், வேறு முகவரி, அல்லது டெலிவரி ரத்து?',
  },
  optout_ok: {
    safe: true,
    en: () => 'Understood. You will not receive any more messages from us about this order.',
    hinglish: () => 'Samajh gaya. Ab aapko is order ke baare mein hamari taraf se koi message nahi aayega.',
    hi: () => 'समझ गया। अब आपको इस ऑर्डर के बारे में हमारी ओर से कोई संदेश नहीं आएगा।',
    ta: () => 'புரிந்தது. இந்த ஆர்டர் பற்றி இனி எங்களிடமிருந்து செய்திகள் வராது.',
  },
  abuse_close: {
    en: (v) => `We are sorry for the trouble. We will stop messaging now. If you need help, please contact ${v.ops}.`,
    hinglish: (v) => `Pareshani ke liye maaf kijiye. Hum ab message nahi karenge. Madad chahiye ho to ${v.ops} se sampark karein.`,
    hi: (v) => `परेशानी के लिए क्षमा करें। हम अब संदेश नहीं भेजेंगे। मदद चाहिए तो ${v.ops} से संपर्क करें।`,
    ta: (v) => `சிரமத்திற்கு மன்னிக்கவும். இனி செய்தி அனுப்ப மாட்டோம். உதவி வேண்டுமெனில் ${v.ops} ஐ தொடர்பு கொள்ளவும்.`,
  },
  no_promise: {
    safe: true,
    en: () => 'I am not able to offer price changes or refunds here. I can arrange a new delivery attempt, or return the order to the seller if you prefer. Which would you like?',
    hinglish: () => 'Main yahan price mein badlav ya refund ka vaada nahi kar sakta. Main nayi delivery arrange kar sakta hoon, ya aap chahein to order seller ko wapas bhej sakta hoon. Aap kya chahenge?',
    hi: () => 'मैं यहाँ कीमत में बदलाव या रिफंड का वादा नहीं कर सकता। मैं नई डिलीवरी तय कर सकता हूँ, या आप चाहें तो ऑर्डर विक्रेता को वापस भेज सकता हूँ। आप क्या चाहेंगे?',
    ta: () => 'விலை மாற்றம் அல்லது பணத்தைத் திருப்பித் தருவதாக என்னால் இங்கே உறுதியளிக்க முடியாது. புதிய டெலிவரி ஏற்பாடு செய்யலாம், அல்லது விரும்பினால் ஆர்டரை விற்பனையாளருக்குத் திருப்பி அனுப்பலாம். எது வேண்டும்?',
  },
  redirect: {
    en: () => 'I can only help with your delivery. Would you like a new delivery day and time, an address change, or to cancel the delivery?',
    hinglish: () => 'Main sirf aapki delivery mein madad kar sakta hoon. Kya aapko naya din aur samay, address badalna, ya delivery cancel karna hai?',
    hi: () => 'मैं केवल आपकी डिलीवरी में मदद कर सकता हूँ। क्या आपको नया दिन और समय, पता बदलना, या डिलीवरी रद्द करनी है?',
    ta: () => 'உங்கள் டெலிவரி பற்றி மட்டுமே என்னால் உதவ முடியும். புதிய நாள், நேரம், முகவரி மாற்றம், அல்லது டெலிவரி ரத்து வேண்டுமா?',
  },
  clarify: {
    en: () => 'Sorry, I did not understand. Please tell me a day and time for delivery (for example "tomorrow evening"), or say if you want to change the address or cancel.',
    hinglish: () => 'Maaf kijiye, samajh nahi aaya. Delivery ka din aur samay bataiye (jaise "kal shaam"), ya address badalna ya cancel karna ho to batayein.',
    hi: () => 'क्षमा करें, समझ नहीं आया। डिलीवरी का दिन और समय बताइए (जैसे "कल शाम"), या पता बदलना या रद्द करना हो तो बताइए।',
    ta: () => 'மன்னிக்கவும், புரியவில்லை. டெலிவரிக்கான நாள், நேரம் சொல்லுங்கள் (உதா: "நாளை மாலை"), அல்லது முகவரி மாற்ற / ரத்து செய்ய வேண்டுமா என்று சொல்லுங்கள்.',
  },
  handoff: {
    en: (v) => `Thank you. Our team will contact you shortly. You can also reach ${v.ops}.`,
    hinglish: (v) => `Shukriya. Hamari team aapse jaldi sampark karegi. Aap ${v.ops} se bhi baat kar sakte hain.`,
    hi: (v) => `धन्यवाद। हमारी टीम जल्द ही आपसे संपर्क करेगी। आप ${v.ops} से भी बात कर सकते हैं।`,
    ta: (v) => `நன்றி. எங்கள் குழு விரைவில் உங்களைத் தொடர்பு கொள்ளும். நீங்கள் ${v.ops} ஐயும் தொடர்பு கொள்ளலாம்.`,
  },
  with_team: {
    en: (v) => `Your message is with our team, and they will get back to you. You can also reach ${v.ops}.`,
    hinglish: (v) => `Aapka message hamari team ke paas hai, woh aapse sampark karegi. Aap ${v.ops} se bhi baat kar sakte hain.`,
    hi: (v) => `आपका संदेश हमारी टीम के पास है, वे आपसे संपर्क करेंगे। आप ${v.ops} से भी बात कर सकते हैं।`,
    ta: (v) => `உங்கள் செய்தி எங்கள் குழுவிடம் உள்ளது, அவர்கள் உங்களைத் தொடர்பு கொள்வார்கள். நீங்கள் ${v.ops} ஐயும் தொடர்பு கொள்ளலாம்.`,
  },
  sorry_continue: {
    en: () => 'Sorry for the trouble. I only want to help you get your parcel. Tell me a day and time, or say if you want to change the address or cancel.',
    hinglish: () => 'Pareshani ke liye maaf kijiye. Main bas aapka parcel pahunchane mein madad karna chahta hoon. Din aur samay bataiye, ya address badalna ya cancel karna ho to batayein.',
    hi: () => 'परेशानी के लिए क्षमा करें। मैं बस आपका पार्सल पहुँचाने में मदद करना चाहता हूँ। दिन और समय बताइए, या पता बदलना या रद्द करना हो तो बताइए।',
    ta: () => 'சிரமத்திற்கு மன்னிக்கவும். உங்கள் பார்சலை சேர்க்க உதவவே விரும்புகிறேன். நாள், நேரம் சொல்லுங்கள், அல்லது முகவரி மாற்ற / ரத்து செய்ய வேண்டுமா என்று சொல்லுங்கள்.',
  },
  explain: {
    en: (v) => `This is Dellivery, the delivery partner. Your ${v.item} from the shop "${v.brand}" has not been delivered yet. I can book a new day and time, change the address, or cancel it. What would you like?`,
    hinglish: (v) => `Yeh Dellivery hai, delivery partner. "${v.brand}" shop se aapka ${v.item} abhi deliver nahi hua hai. Main naya din aur samay book kar sakta hoon, address badal sakta hoon, ya order cancel kar sakta hoon. Aap kya chahte hain?`,
    hi: (v) => `यह Dellivery है, डिलीवरी पार्टनर। "${v.brand}" दुकान से आपका ${v.item} अभी डिलीवर नहीं हुआ है। मैं नया दिन और समय बुक कर सकता हूँ, पता बदल सकता हूँ, या ऑर्डर रद्द कर सकता हूँ। आप क्या चाहते हैं?`,
    ta: (v) => `இது Dellivery, டெலிவரி பார்ட்னர். "${v.brand}" கடையிலிருந்து உங்கள் ${v.item} இன்னும் டெலிவரி ஆகவில்லை. புதிய நாள், நேரம் பதிவு செய்யலாம், முகவரி மாற்றலாம், அல்லது ரத்து செய்யலாம். என்ன செய்ய வேண்டும்?`,
  },
  check_received: {
    en: (v) => `Thank you for telling us. I have not changed anything, and our team will check the delivery record. You can also reach ${v.ops}.`,
    hinglish: (v) => `Batane ke liye shukriya. Maine kuch nahi badla hai, hamari team delivery record check karegi. Aap ${v.ops} se bhi baat kar sakte hain.`,
    hi: (v) => `बताने के लिए धन्यवाद। मैंने कुछ नहीं बदला है, हमारी टीम डिलीवरी रिकॉर्ड जाँचेगी। आप ${v.ops} से भी बात कर सकते हैं।`,
    ta: (v) => `தெரிவித்ததற்கு நன்றி. நான் எதையும் மாற்றவில்லை, எங்கள் குழு டெலிவரி பதிவைச் சரிபார்க்கும். நீங்கள் ${v.ops} ஐயும் தொடர்பு கொள்ளலாம்.`,
  },
  pin_mismatch: {
    en: (v) => `Pincode ${v.pin} does not look like a ${v.place} pincode. Please send the correct pincode. If ${v.pin} is right, send it again.`,
    hinglish: (v) => `Pincode ${v.pin} ${v.place} ka nahi lag raha. Kripya sahi pincode bhejiye. Agar ${v.pin} hi sahi hai, to dobara bhejiye.`,
    hi: (v) => `पिनकोड ${v.pin} ${v.place} का नहीं लगता। कृपया सही पिनकोड भेजें। अगर ${v.pin} ही सही है, तो दोबारा भेजें।`,
    ta: (v) => `பின்கோடு ${v.pin} ${v.place} பகுதியுடையதாகத் தெரியவில்லை. சரியான பின்கோடு அனுப்பவும். ${v.pin} சரி என்றால், மீண்டும் அனுப்பவும்.`,
  },
  too_late: {
    en: (v) => `Sorry, this shipment can no longer be changed here. Our team will check and contact you. You can also reach ${v.ops}.`,
    hinglish: (v) => `Maaf kijiye, is shipment mein ab yahan badlav nahi ho sakta. Hamari team check karke sampark karegi. Aap ${v.ops} se bhi baat kar sakte hain.`,
    hi: (v) => `क्षमा करें, इस शिपमेंट में अब यहाँ बदलाव नहीं हो सकता। हमारी टीम जाँच कर संपर्क करेगी। आप ${v.ops} से भी बात कर सकते हैं।`,
    ta: (v) => `மன்னிக்கவும், இந்த ஷிப்மென்டை இனி இங்கே மாற்ற முடியாது. எங்கள் குழு சரிபார்த்து தொடர்பு கொள்ளும். நீங்கள் ${v.ops} ஐயும் தொடர்பு கொள்ளலாம்.`,
  },
  not_offered: {
    en: (v) => `Thank you. I can't change that here for this order, so I've passed it to our team and they will contact you. You can also reach ${v.ops}.`,
    hinglish: (v) => `Shukriya. Is order ke liye main yeh yahan nahi badal sakta, isliye maine hamari team ko de diya hai, woh aapse sampark karegi. Aap ${v.ops} se bhi baat kar sakte hain.`,
    hi: (v) => `धन्यवाद। इस ऑर्डर के लिए मैं यह यहाँ नहीं बदल सकता, इसलिए मैंने इसे हमारी टीम को दे दिया है, वे आपसे संपर्क करेंगे। आप ${v.ops} पर भी बात कर सकते हैं।`,
    ta: (v) => `நன்றி. இந்த ஆர்டருக்கு இதை இங்கே மாற்ற முடியாது, அதனால் எங்கள் குழுவிடம் ஒப்படைத்துள்ளேன், அவர்கள் உங்களைத் தொடர்புகொள்வார்கள். நீங்கள் ${v.ops} ஐயும் தொடர்புகொள்ளலாம்.`,
  },
  queued: {
    en: () => 'Thank you. We are confirming this with our system and will update you here shortly.',
    hinglish: () => 'Shukriya. Hum system mein ise confirm kar rahe hain aur jaldi aapko yahin update denge.',
    hi: () => 'धन्यवाद। हम सिस्टम में इसकी पुष्टि कर रहे हैं और जल्द ही आपको यहीं बताएँगे।',
    ta: () => 'நன்றி. இதை எங்கள் அமைப்பில் உறுதி செய்து விரைவில் இங்கேயே தெரிவிப்போம்.',
  },
  write_failed: {
    en: (v) => `Sorry, we could not complete this just now. Our team will take it from here. You can also reach ${v.ops}.`,
    hinglish: (v) => `Maaf kijiye, abhi yeh pura nahi ho paya. Hamari team ise aage dekhegi. Aap ${v.ops} se bhi baat kar sakte hain.`,
    hi: (v) => `क्षमा करें, अभी यह पूरा नहीं हो पाया। हमारी टीम इसे आगे देखेगी। आप ${v.ops} से भी बात कर सकते हैं।`,
    ta: (v) => `மன்னிக்கவும், இதை இப்போது முடிக்க இயலவில்லை. எங்கள் குழு தொடரும். நீங்கள் ${v.ops} ஐயும் தொடர்பு கொள்ளலாம்.`,
  },
};

const FIRST = {
  CUSTOMER_NOT_REACHABLE: 'first_not_reachable', FUTURE_DELIVERY_REQUESTED: 'first_future', ADDRESS_ISSUE: 'first_address',
  COD_NOT_READY: 'first_cod', CUSTOMER_REFUSED: 'first_refused',
};
export const firstKey = (reason) => FIRST[reason] || 'first_not_reachable';

// Wording that must never reach a customer as a promise. Templates marked `safe` explain a refusal
// and are exempt; everything else is checked.
const FORBIDDEN = /refund|discount|cashback|free (delivery|shipping)|% ?off|coupon|रिफंड|छूट|डिस्काउंट|தள்ளுபடி|இலவச|ரீஃபண்ட்/i;
const FALLBACK = {
  en: 'Our team will confirm the details with you shortly.',
  hinglish: 'Hamari team jaldi hi aapko details confirm karegi.',
  hi: 'हमारी टीम जल्द ही आपको विवरण की पुष्टि करेगी।',
  ta: 'எங்கள் குழு விரைவில் விவரங்களை உறுதிப்படுத்தும்.',
};
/** True if a text promises money off, a refund or free delivery. Used for desk replies too. */
export const isForbidden = (text) => FORBIDDEN.test(String(text));
export const guard = (text, lang, safe = false) => (!safe && FORBIDDEN.test(text) ? FALLBACK[lang] || FALLBACK.en : text);

// On a Saturday "tomorrow" is a Sunday, when nothing can be booked, so it is never offered as an example.
const NO_SUNDAY = {
  en: { text: [['"tomorrow evening"', '"day after tomorrow evening"'], ['today, tomorrow or the day after?', 'today or the day after tomorrow?']], chip: ['Tomorrow ', 'Day after tomorrow '] },
  hinglish: { text: [['"kal shaam"', '"parso shaam"'], ['aaj, kal ya parso?', 'aaj ya parso?']], chip: ['Kal ', 'Parso '] },
  hi: { text: [['"कल शाम"', '"परसों शाम"'], ['आज, कल या परसों?', 'आज या परसों?']], chip: ['कल ', 'परसों '] },
  ta: { text: [['"நாளை மாலை"', '"நாளை மறுநாள் மாலை"'], ['இன்று, நாளை அல்லது நாளை மறுநாள்?', 'இன்று அல்லது நாளை மறுநாள்?']], chip: ['நாளை ', 'நாளை மறுநாள் '] },
};

/** Render a reply key into {text, chips}. Set vars.tomorrowIsSunday to keep Sunday out of the examples. */
export function render(key, lang, vars = {}) {
  const l = LANGS.includes(lang) ? lang : 'en';
  const t = T[key];
  if (!t) throw new Error('unknown reply key ' + key);
  const v = key === 'bad_date' && T['why_' + vars.why] ? { ...vars, why: T['why_' + vars.why][l]() } : vars;
  let text = guard(t[l](v), l, !!t.safe);
  let chips = t.chips?.[l] || null;
  if (vars.tomorrowIsSunday) {
    for (const [from, to] of NO_SUNDAY[l].text) text = text.replace(from, to);
    chips = chips?.map((c) => c.replace(...NO_SUNDAY[l].chip)) || null;
  }
  return { text, chips, key };
}
export const whyText = (kind, lang) => T['why_' + kind][LANGS.includes(lang) ? lang : 'en']();
export const _templates = T;
