// Does the pincode fit the state or city written in the address? The TMS only says whether it delivers
// to a pincode, so this compares the first two digits (India Post regions). It catches a wrong region,
// not a wrong pincode inside the same state.
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const PLACES = [
  [['delhi', 'दिल्ली', 'டெல்லி'], [11]],
  [['haryana', 'gurgaon', 'gurugram', 'faridabad', 'हरियाणा'], [12, 13]],
  [['punjab', 'chandigarh', 'पंजाब'], range(14, 16)],
  [['himachal'], [17]],
  [['uttar pradesh', 'uttarakhand', 'noida', 'ghaziabad', 'lucknow', 'kanpur', 'उत्तर प्रदेश', 'नोएडा', 'लखनऊ'], range(20, 28)],
  [['rajasthan', 'jaipur', 'राजस्थान'], range(30, 34)],
  [['gujarat', 'ahmedabad', 'surat'], range(36, 39)],
  [['maharashtra', 'mumbai', 'pune', 'nagpur', 'महाराष्ट्र', 'मुंबई'], range(40, 44)],
  [['goa'], [40]],
  [['madhya pradesh', 'indore', 'bhopal', 'chhattisgarh'], range(45, 49)],
  [['telangana', 'hyderabad', 'andhra pradesh'], range(50, 53)],
  [['karnataka', 'bengaluru', 'bangalore'], range(56, 59)],
  [['tamil nadu', 'chennai', 'coimbatore', 'madurai', 'தமிழ்நாடு', 'சென்னை'], range(60, 66)],
  [['kerala', 'kochi'], range(67, 69)],
  [['west bengal', 'kolkata'], range(70, 74)],
  [['odisha', 'bhubaneswar'], range(75, 77)],
  [['assam', 'guwahati'], [78]],
  [['bihar', 'jharkhand', 'patna', 'ranchi', 'बिहार'], range(80, 85)],
];
// "Delhi Road" in Meerut or "Delhi NCR" in Noida does not say the address is in Delhi.
const NOT_A_PLACE = '(?![\\s-]*(road|rd\\b|highway|expressway|bypass|ncr|gate|chowk|marg))';

/** The place named in the address that the pincode does not fit, or null. Any one matching place is enough. */
export function placeMismatch(address, pin) {
  const t = String(address || '').toLowerCase();
  const prefix = Number(String(pin).slice(0, 2));
  let wrong = null;
  for (const [names, prefixes] of PLACES) {
    for (const name of names) {
      const latin = /^[a-z]/.test(name);
      if (!new RegExp(latin ? `\\b${name}\\b${NOT_A_PLACE}` : name, 'u').test(t)) continue;
      if (prefixes.includes(prefix)) return null;
      wrong ||= name.replace(/(^| )[a-z]/g, (c) => c.toUpperCase());
    }
  }
  return wrong;
}
