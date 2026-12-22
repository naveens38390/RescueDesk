import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, parsePincode, parseDay, parseSlot, isStop, isAbuse, detectLanguage, maskForLlm } from '../src/nlu.js';
import { allowedDates, checkSlot } from '../src/ist.js';

test('STOP in four languages, but "phone band tha" is not STOP', () => {
  for (const t of ['STOP', 'stop', 'Stop bhejna band karo', 'मैसेज मत भेजो', 'நிறுத்து']) assert.ok(isStop(t), t);
  assert.ok(!isStop('Phone band tha, kal bhej do'));
  assert.ok(!isStop('फ़ोन बंद था, कल भेजो'));
  assert.ok(isAbuse('stop wasting my time') && !isStop('stop wasting my time'));
});
test('date words: longest first, Tamil day-after-tomorrow', () => {
  assert.equal(parseDay('நாளை மறுநாள் மாலை'), 2);
  assert.equal(parseDay('நாளை காலை'), 1);
  assert.equal(parseDay('parso'), 2);
  assert.equal(parseDay('day after tomorrow'), 2);
  assert.equal(parseDay('tomorrow'), 1);
  assert.equal(parseDay('aaj shaam'), 0);
  assert.equal(parseDay('hello'), null);
});
test('slots', () => {
  assert.equal(parseSlot('कल सुबह'), 'morning');
  assert.equal(parseSlot('kal dopahar'), 'afternoon');
  assert.equal(parseSlot('மாலை'), 'evening');
});
test('pincode: 5 and 7 digits are flagged invalid, phone numbers ignored', () => {
  assert.deepEqual(parsePincode('pincode 41102'), { pin: '41102', valid: false });
  assert.deepEqual(parsePincode('411021'), { pin: '411021', valid: true });
  assert.equal(parsePincode('call 9876543210'), null);
  assert.equal(parsePincode('0123456').valid, false);
});
test('address extraction in four languages', () => {
  const want = { line1: 'Flat 302, Shanti Apartments, Sector 21', landmark: 'SBI ATM' };
  for (const t of ['The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038',
    'Address galat hai. Flat 302, Shanti Apartments, Sector 21, SBI ATM ke paas, pincode 560038',
    'पता गलत है। Flat 302, Shanti Apartments, Sector 21, SBI ATM के पास, पिनकोड 560038',
    'முகவரி தவறு. Flat 302, Shanti Apartments, Sector 21, SBI ATM அருகில், பின்கோடு 560038']) {
    assert.deepEqual(parse(t).address, want, t);
    assert.equal(parse(t).pin.pin, '560038');
  }
});
test('a bare pincode correction is not an address', () => {
  assert.equal(parse('Sorry, 400021 hai').address, null);
  assert.equal(parse('माफ़ कीजिए, 226010 है').address, null);
});
test('Devanagari yes with chandrabindu is recognised', () => {
  assert.ok(parse('हाँ, सही है').yes);
  assert.ok(parse('ஆம், சரி').yes);
});
test('language detection', () => {
  assert.equal(detectLanguage('Main ghar pe nahi tha'), 'hinglish');
  assert.equal(detectLanguage('I was travelling, deliver tomorrow please'), 'en');
  assert.equal(detectLanguage('STOP'), null);
  assert.equal(detectLanguage('नमस्ते'), 'hi');
});
test('masking removes phones, pincodes and address-like text', () => {
  const m = maskForLlm('call 9876543210, Flat 302, Shanti Apartments, pincode 560038');
  assert.ok(!/\d{5}/.test(m), m);
});
test('IST window: today..+3, never Sunday', () => {
  const sat = new Date('2026-12-26T05:00:00Z'); // Saturday
  const a = allowedDates(sat).map((x) => x.date);
  assert.ok(!a.includes('2026-12-27')); // Sunday excluded
  assert.deepEqual(a, ['2026-12-26', '2026-12-28', '2026-12-29']);
  assert.equal(checkSlot(sat, 1, 'morning').reason, 'sunday');
  assert.equal(checkSlot(sat, 4, 'morning').reason, 'out_of_window');
  assert.equal(checkSlot(new Date('2026-12-21T12:00:00Z'), 0, 'morning').reason, 'slot_passed'); // 17:30 IST
});
