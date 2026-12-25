# منصة دَوامي (Dawami HR)

نظام ويب سحابي متعدد الشركات (Multi-Tenant SaaS) لإدارة الحضور والانصراف وأجهزة البصمة والشفتات والإجازات والرواتب بالدينار العراقي (`IQD`)، بواجهة عربية كاملة (`RTL`).

## المتطلبات والتشغيل
- **Node.js 22+** (يعتمد على `node:sqlite` المدمجة في Node 22 بدون حاجة لتثبيت قاعدة بيانات خارجية).

```bash
npm install
npm start
```

سيعمل النظام على: `http://localhost:3000`
وعند التشغيل الأول تُنشأ قاعدة البيانات `data/dawami.db` تلقائياً وتُزرع البيانات التجريبية لشركتين.

لإعادة ضبط البيانات التجريبية من الصفر:
```bash
npm run seed
```

## حسابات التجربة (كلمة المرور للجميع: `Admin@123`)
| اسم المستخدم | الصلاحية | الوصف |
| :--- | :--- | :--- |
| `admin` | `super_admin` | مدير المنصة (يمكنه التبديل بين الشركات وإنشاء شركات جديدة) |
| `dijla_admin` | `company_admin` | مدير شركة دجلة للتجارة العامة |
| `hr` | `hr_manager` | مسؤول الموارد البشرية |
| `basra_mgr` | `branch_manager` | مدير فرع البصرة (يرى موظفي فرعه فقط) |

## ربط أجهزة البصمة الحقيقية (ZKTeco / TIMY)
- **ZKTeco ADMS / iClock:** `GET/POST /iclock/cdata?SN=<SERIAL_NUMBER>&table=ATTLOG`
- **TIMY / Mobile / JSON Webhook:** `POST /api/devices/push` مع الترويسة `X-Device-Key: <DEVICE_API_KEY>`

مثال طلب JSON:
```bash
curl -X POST http://localhost:3000/api/devices/push \
  -H "Content-Type: application/json" \
  -H "X-Device-Key: YOUR_DEVICE_KEY" \
  -d '{"device_user_id":"101","punch_type":"check_in","verify_mode":"face"}'
```

## هيكل المشروع
- `server/index.js`: خادم Express وجميع مسارات REST API وSSE وتصدير/استيراد Excel وADMS.
- `server/db.js`: مخطط قاعدة بيانات SQLite متعدد الشركات (`company_id`).
- `server/auth.js`: تشفير كلمات المرور (`scrypt`) وتوقيع الجلسات (HMAC-SHA256) والتحقق من الصلاحيات.
- `server/attendanceEngine.js`: محرك احتساب الحضور والانصراف والشفتات المتغيرة والليلية والرواتب بالدينار العراقي.
- `server/events.js`: بث SSE المباشر للحركات الفورية لكل شركة.
- `server/seed.js`: زراعة بيانات عراقية واقعية لشركتين.
- `public/index.html` و`public/css/*` و`public/js/*`: واجهة SPA عربية (`RTL`) تدعم الوضع الفاتح والداكن والطباعة.
