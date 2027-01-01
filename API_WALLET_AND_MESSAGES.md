# MsgConnect Pro API — Wallet Balance aur Message History

Is doc me 2 API hain:

| # | Kaam | Endpoint |
|---|---|---|
| 1 | Wallet balance dekhna | `GET /wallet/credits` |
| 2 | Saare messages status ke saath dekhna | `GET /messages` |

## Base URL aur API key

```
Base URL : https://api.msgconnectpro.com/api/v1/public/v1
Header   : X-API-Key: bsp_live_xxxxxxxx
```

- Har request me `X-API-Key` header bhejna zaroori hai. `Bearer` mat lagao.
- API key se hi organization pehchani jaati hai, alag se koi organization ID nahi bhejni.
- Key sirf apne server par rakho. Website ya mobile app ke code me mat daalo.

---

## 1. Wallet balance

```
GET /wallet/credits
```

Koi parameter nahi chahiye.

```bash
curl -H "X-API-Key: bsp_live_xxxxxxxx" \
  "https://api.msgconnectpro.com/api/v1/public/v1/wallet/credits"
```

**Response**

```json
{
  "transactional": 4820,
  "promotional": 1200,
  "authentication": 300,
  "balance": 1250.5,
  "blockOnEmpty": true,
  "thresholds": {
    "transactional": 100,
    "promotional": 100,
    "authentication": 20
  }
}
```

| Field | Matlab |
|---|---|
| `transactional` | Bache hue credits: utility template, text aur media messages |
| `promotional` | Bache hue credits: marketing template |
| `authentication` | Bache hue credits: OTP / authentication template |
| `balance` | Wallet me paisa, **rupaye** me. Sirf reseller ke clients ke liye, baaki sab me `0` |
| `blockOnEmpty` | `true` = credit khatam hone par message nahi jayega |
| `thresholds` | Har category me kitne credits par balance "low" maana jata hai |

1 message = 1 credit.

---

## 2. Message history

```
GET /messages
```

Bheje hue aur aaye hue messages, har ek apne status ke saath. Sabse naya message pehle.

```bash
curl -H "X-API-Key: bsp_live_xxxxxxxx" \
  "https://api.msgconnectpro.com/api/v1/public/v1/messages?page=1&limit=50"
```

**Query parameters** (sab optional)

| Parameter | Value | Default |
|---|---|---|
| `page` | Page number, 1 se shuru | `1` |
| `limit` | Ek page me kitne messages, max `200` | `50` |
| `status` | `queued`, `sent`, `delivered`, `read`, `failed` | sab |
| `direction` | `outbound` = aapne bheja, `inbound` = customer ne bheja | dono |
| `phone` | Customer ka number, jaise `919876543210` ya `9876543210` | sab |
| `startDate` | Is time se, jaise `2026-12-31T18:30:00Z` | – |
| `endDate` | Is time tak, jaise `2027-01-01T18:29:59Z` | – |

Date **UTC** me do. India ka time UTC se 5:30 ghante aage hai, isliye upar wale example me
`startDate` aur `endDate` milkar 1 January 2027 ka poora din (IST) dete hain.

Example: 1 January ke saare failed messages

```bash
curl -H "X-API-Key: bsp_live_xxxxxxxx" \
  "https://api.msgconnectpro.com/api/v1/public/v1/messages?status=failed&startDate=2026-12-31T18:30:00Z&endDate=2027-01-01T18:29:59Z"
```

**Response**

```json
{
  "data": [
    {
      "messageId": "wamid.HBgMOTE5ODc2NTQzMjEwFQIAERgSQjI",
      "direction": "outbound",
      "from": "919000000000",
      "to": "919876543210",
      "type": "text",
      "status": "delivered",
      "failureReason": null,
      "creditRefunded": false,
      "content": { "text": "Aapka order bhej diya gaya hai" },
      "campaignId": null,
      "createdAt": "2027-01-01T10:00:00.000Z",
      "sentAt": "2027-01-01T10:00:00.000Z",
      "deliveredAt": "2027-01-01T10:00:03.000Z",
      "readAt": null,
      "failedAt": null
    }
  ],
  "total": 1240,
  "page": 1,
  "limit": 50,
  "pages": 25
}
```

| Field | Matlab |
|---|---|
| `messageId` | Message ki ID, wahi jo message bhejne par mili thi |
| `direction` | `outbound` ya `inbound` |
| `from`, `to` | Bhejne wale aur paane wale ka number |
| `type` | `text`, `template`, `image`, `video`, `audio`, `document` wagairah |
| `status` | Abhi ka status (neeche table dekho) |
| `failureReason` | Fail hone ki wajah, warna `null` |
| `creditRefunded` | Failed message ka refund process hua ya nahi. Asli balance ke liye API 1 dekho |
| `content` | Message ka content. `type` ke hisaab se alag: text me `text`, template me `templateName`, media me `mediaUrl` ya `mediaId` |
| `campaignId` | Campaign se gaya to uski ID, warna `null` |
| `createdAt` | Record banne ka time |
| `sentAt`, `deliveredAt`, `readAt`, `failedAt` | Us status ka time. Wo status nahi aaya to `null` |
| `total`, `pages` | Kul messages aur kul pages |

**Status ka matlab** (bheje hue messages ke liye)

| Status | Matlab |
|---|---|
| `queued` | Bhejne ke liye line me hai |
| `sent` | WhatsApp ko bhej diya |
| `delivered` | Customer ke phone par pahunch gaya |
| `read` | Customer ne padh liya |
| `failed` | Nahi pahuncha, wajah `failureReason` me |

**Ye messages list me nahi aate**

- Jo bhejte waqt hi error de gaye. Unka error send API ke response me hi milta hai.
- AI auto-reply aur flow-builder ke bheje hue messages.

### Poori history nikalna

`endDate` ko ek hi time par fix rakho aur `page` badhate jao. `endDate` fix nahi karoge to beech
me naye messages aane par kuch messages do baar milenge.

```js
const BASE = 'https://api.msgconnectpro.com/api/v1/public/v1';

async function getAllMessages(apiKey) {
  const endDate = new Date().toISOString();
  const all = [];
  let page = 1;
  let pages = 1;

  do {
    const res = await fetch(`${BASE}/messages?limit=200&page=${page}&endDate=${endDate}`, {
      headers: { 'X-API-Key': apiKey },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);

    const body = await res.json();
    all.push(...body.data);
    pages = body.pages;
    page++;
    await new Promise((r) => setTimeout(r, 700)); // rate limit ke andar rehne ke liye
  } while (page <= pages);

  return all;
}
```

---

## Errors

```json
{
  "statusCode": 401,
  "timestamp": "2027-01-01T10:00:00.000Z",
  "path": "/api/v1/public/v1/messages",
  "message": "Invalid or expired API key"
}
```

| Code | Matlab | Kya karo |
|---|---|---|
| `400` | Parameter galat hai, jaise `limit=500` ya galat `status`. `message` me list aati hai | Parameter theek karo |
| `401` | API key nahi bheji, galat hai, ya expire ho gayi | Key check karo |
| `403` | Organization active nahi hai, ya aapka IP allowed nahi hai | Support se baat karo |
| `429` | Bahut zyada requests | 1 minute ruk kar dobara try karo |
| `500` | Server error | Thodi der baad dobara try karo |

**Rate limit:** har API par 1 minute me 100 requests.
