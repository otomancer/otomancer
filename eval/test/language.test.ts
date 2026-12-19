// The language rule (docs/testing.md, Language rule): an identifier on the Explanation, and a script check on the
// names for ja and zh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLanguage } from '../src/language.ts';

const texts = {
  en: 'Two soft tables are layered and detuned a little, then rounded off with a low filter so that the chords swell in slowly.',
  it: 'Due tabelle morbide sono sovrapposte e leggermente scordate, poi arrotondate da un filtro basso perché gli accordi si gonfino lentamente.',
  fr: 'Deux tables douces sont superposées et légèrement désaccordées, puis arrondies par un filtre grave pour que les accords montent lentement.',
  es: 'Dos tablas suaves se superponen y se desafinan un poco, luego un filtro grave las redondea para que los acordes crezcan lentamente.',
  de: 'Zwei weiche Wellentabellen werden übereinandergelegt und leicht verstimmt, dann rundet ein tiefer Filter sie ab, damit die Akkorde langsam anschwellen.',
  ja: 'やわらかな二つのテーブルを重ねて少しだけずらし、低いフィルターで丸めることで、和音がゆっくりと膨らんでいきます。',
  'zh-Hans': '两个柔和的波表叠加在一起并稍微失谐，再用低通滤波器修圆，让和弦缓缓地膨胀开来。',
} as const;

const names = (name: string, macro: string) => ({ name, macroNames: [macro, macro, macro, macro] });

test('the Explanation is identified in each of the seven languages', () => {
  for (const [language, explanation] of Object.entries(texts)) {
    const given = language === 'ja' ? names('竹の光', 'かぜ') : language === 'zh-Hans' ? names('晨雾', '钟声') : names('Name', 'Macro');
    assert.deepEqual(checkLanguage(language, { ...given, explanation }), { pass: true, identified: language, scriptOk: true }, language);
  }
});

test('an Explanation in another language fails', () => {
  assert.deepEqual(checkLanguage('it', { ...names('Nome', 'Luce'), explanation: texts.en }), { pass: false, identified: 'en', scriptOk: true });
});

test('ja and zh names must be in their own script', () => {
  assert.equal(checkLanguage('ja', { ...names('Bamboo Light', 'かぜ'), explanation: texts.ja }).scriptOk, false);
  assert.equal(checkLanguage('ja', { ...names('竹の光', 'Wind'), explanation: texts.ja }).pass, false);
  assert.equal(checkLanguage('zh-Hans', { ...names('晨雾', 'Bells'), explanation: texts['zh-Hans'] }).scriptOk, false);
  assert.equal(checkLanguage('zh-Hans', { ...names('かぜ', '钟声'), explanation: texts['zh-Hans'] }).scriptOk, false, 'kana is not Chinese');
});
