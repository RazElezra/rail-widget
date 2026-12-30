# פיתוח

## פקודות

```bash
npm install
npm test                                   # טסטים (Vitest): מנוע המיקום, החיפוש ופענוח הנתונים
npm run typecheck                          # בדיקת טיפוסים לכל החבילות
npm run demo                               # החלונית בדפדפן עם נתוני דוגמה: http://localhost:5173
npm start                                  # האפליקציה עצמה (Electron) עם נתונים אמיתיים
RAIL_DEMO=1 npm run start -w apps/desktop  # האפליקציה עם נתוני דוגמה
npm run cli -- "חיפה מרכז" "תל אביב מרכז"  # חיפוש אמיתי בטרמינל: רכבות, מיקום ועיכוב
```

לא צריך מפתח API. אם רצים מאחורי פרוקסי (למשל בסביבת ענן), צריך להגדיר `NODE_USE_ENV_PROXY=1` לפני `npm run cli`.

## בניית האפליקציה (DMG)

```bash
npm run dist     # על Mac: apps/desktop/release/Rail-Widget-arm64.dmg, Rail-Widget-x64.dmg (+ zip)
```

```bash
npm run dist:win # על Windows: apps/desktop/release/Rail-Widget.exe
```

ב-GitHub הבנייה רצה ב-workflow ‏[`build.yml`](../.github/workflows/build.yml), על שרת Mac ועל שרת Windows: ידנית מלשונית Actions, או אוטומטית כשנוצר תג כמו `v0.2.0`, ואז הקבצים מצורפים ל-Release. הקבצים מצורפים רק אחרי שגם הבנייה ל-Mac וגם הבנייה ל-Windows הצליחו, כך שלא נוצר Release שחסרים בו קבצים. כדי לבנות מחדש את הקבצים של Release קיים, מריצים את ה-workflow ידנית וממלאים `release_tag` (למשל `v0.2.2`).

ב-Mac כל ארכיטקטורה (arm64, ‏x64) נבנית בהרצה נפרדת של electron-builder. בהרצה אחת שני קובצי ה-DMG נוצרים במקביל עם אותו שם volume, ו-hdiutil נכשל באקראי.

אף אחת מהגרסאות לא חתומה אצל Apple או Microsoft: ב-Mac פותחים בפעם הראשונה עם קליק ימני ← Open, וב-Windows לוחצים More info ← Run anyway באזהרת SmartScreen.

## בדיקה של האפליקציה האמיתית (smoke test)

```bash
npm run pack -w apps/desktop   # בונה את האפליקציה בלי מתקין, ל-apps/desktop/release
npm run smoke                  # מפעיל אותה ובודק את כל המסלול; צילומי מסך ב-smoke-screenshots/
```

ב-Linux מריצים עם תצוגה וירטואלית: `xvfb-run -a npm run smoke`. ה-workflow ‏[`test.yml`](../.github/workflows/test.yml) מריץ את זה בכל push על Windows, ‏macOS ו-Linux, ומעלה את צילומי המסך ואת המתקין של Windows כ-artifacts. ב-Windows הוא גם בודק את המתקין עצמו: מתקין בשקט, בודק שנוצרו קיצורי דרך, מריץ את הבדיקה על האפליקציה המותקנת, מסיר ובודק שלא נשאר כלום. הבדיקה מפעילה את האפליקציה עם נתוני דוגמה (`RAIL_DEMO=1`) ותיקיית הגדרות זמנית (`RAIL_USER_DATA`), ובודקת:
- שהחלון "תמיד מעל" ושאי אפשר להגדיל אותו.
- את הרוחב והגובה במצב רגיל ובמצב ממוזער, ושהרוחב יציב לאורך זמן.
- שיש אייקון במגש ושאין שגיאות בדף.
- שהאפליקציה נסגרת לבד כשהתהליך שהפעיל אותה נסגר.

האייקונים נוצרים בסקריפטים: `node apps/desktop/scripts/app-icon.cjs apps/desktop/build` לאייקון האפליקציה, ו-`node apps/desktop/scripts/tray-icon.cjs apps/desktop/assets` לאייקון שבשורת התפריטים.

## הדמו בדפדפן

`npm run demo` מריץ את הממשק בלי Electron ובלי רשת (`apps/desktop/src/widget/backend.ts`). רשימת התחנות אמיתית, והנסיעות לדוגמה. אפשר להוסיף לכתובת:

| פרמטר | מה עושה |
|---|---|
| `?ago=40` | פותח ישר נסיעה שיצאה לפני 40 דקות. בלי הפרמטר נפתח חלון הבחירה |
| `?stale=20` | הנתון בן 20 דקות. מעל 15 מוצג "אין מיקום עדכני" |
| `?transfer` | נסיעה עם החלפת רכבת |
| `?lang=en` / `?lang=he` | שפת הממשק. בלי הפרמטר: לפי שפת הדפדפן |
| `?mini` | נפתח ממוזער לאייקון |
| `?delay=9` | הרכבת הראשונה מאחרת 9 דקות (כדי לראות את אזהרת ההחלפה, יחד עם `?transfer`) |
| `?tick` | שולח עדכון כל שנייה וחיפוש לוקח 2.5 שניות, כמו באפליקציה האמיתית |

## בדיקות בדפדפן וצילומי מסך

שני הסקריפטים צריכים `npm run demo` רץ ו-Playwright מותקן:

```bash
node apps/desktop/scripts/picker-check.cjs     # מסלול הבחירה: החלון לא נסגר מעדכונים, החלפת רכבת, עריכת תחנה
node apps/desktop/scripts/screenshots.cjs en   # צילומי מסך באנגלית, במצב כהה, ל-docs/screenshots
node apps/desktop/scripts/screenshots.cjs he   # בעברית, ל-docs/screenshots/he
```

`picker-check` נכתב בעקבות באג: חלון הבחירה נסגר מעצמו בכל עדכון בזמן אמת. הסקריפט מוודא שזה לא חוזר.

## עדכון רשימת התחנות

הרשימה נמצאת ב-`packages/data/src/stations.ts`. כשנפתחת תחנה חדשה או שתחנה משנה שם, מייצרים אותה מחדש מהנתונים החיים עם `StrideSource.fetchStations()`. למשל:

```bash
npx tsx -e "import('./packages/data/src/stride.ts').then(async m => console.log(JSON.stringify(await new m.StrideSource().fetchStations())))"
```

תחנות ששמן לא כולל את העיר מקבלות שדה `city` (טבלת `CITY_BY_CODE` ב-`stride.ts`), כדי שחיפוש לפי עיר ימצא גם אותן. למשל "השלום" נמצאת בתל אביב.

## שפות

כל הטקסטים של הממשק נמצאים ב-`apps/desktop/src/widget/i18n.ts` (עברית ואנגלית). שמות התחנות באנגלית נמצאים ב-`stations.ts` (שדה `en`), והתצוגה עוברת דרך `stationName()`. השפה נשמרת ב-`prefs.json`, וכיוון הטקסט (RTL/LTR) מתחלף יחד איתה. לכן ה-CSS משתמש במאפיינים לוגיים (`inset-inline-start` ולא `right`).

## מבנה הקוד

| קובץ | תפקיד |
|---|---|
| `packages/core/src/estimate.ts` | `estimatePosition`: איפה הרכבת עכשיו ומה רמת הדיוק |
| `packages/data/src/stride.ts` | חיפוש (`searchTrips`, `targetedTrips`), השלמת תחנות (`hydrate`) ומיקום ועיכוב (`fetchRealtime`) |
| `packages/data/src/source.ts` | הממשק `TripSource` שכל מקור נתונים מממש |
| `apps/desktop/src/main/main.ts` | חלון, עדכון כל דקה, IPC, שמירה, עותק יחיד |
| `apps/desktop/src/widget/Picker.tsx` | חלון הבחירה: השלמה אוטומטית, מועדפים, רשימת רכבות |
| `apps/desktop/src/widget/Widget.tsx` | החלונית: איפה עכשיו, הבאה, יעד, עיכוב |
| `apps/desktop/src/widget/App.tsx` | מעבר בין חלון הבחירה לחלונית. נסגר רק בלחיצה על רכבת |

## הוספת מקור נתונים

מממשים את `TripSource` (`searchTrips`, `fetchRealtime`, `listStations`, ואפשר גם `hydrate`) ומחליפים את `source` ב-`main.ts`. המנוע והממשק לא תלויים במקור. כך, למשל, אפשר להוסיף בעתיד SIRI ישירות ממשרד התחבורה.
