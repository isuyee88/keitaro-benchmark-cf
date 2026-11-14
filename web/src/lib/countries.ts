// countries.ts —— ISO-3166-1 alpha-2 国家目录（#293 Offer Countries 结构化多选）。
// 契约：Offer.country 存 JSON 字符串数组（如 ["US","DE"]），note-only 无运行时消费
// （国家定向走 flow country filter 匹配 cf.country ISO-2，见 src/lib/entities.ts 注释）。
// 目录用于 UI 选项与展示名；历史数据中的未知/小写码原样保留可编辑（parseCountryCodes 不丢码）。

/** 官方 ISO 3166-1 alpha-2 全量清单（code:英文名，逗号分隔便于压缩维护）。 */
const RAW =
  "AD:Andorra,AE:United Arab Emirates,AF:Afghanistan,AG:Antigua and Barbuda,AI:Anguilla,AL:Albania,AM:Armenia," +
  "AO:Angola,AQ:Antarctica,AR:Argentina,AS:American Samoa,AT:Austria,AU:Australia,AW:Aruba,AX:Åland Islands," +
  "AZ:Azerbaijan,BA:Bosnia and Herzegovina,BB:Barbados,BD:Bangladesh,BE:Belgium,BF:Burkina Faso,BG:Bulgaria," +
  "BH:Bahrain,BI:Burundi,BJ:Benin,BL:Saint Barthélemy,BM:Bermuda,BN:Brunei Darussalam,BO:Bolivia," +
  "BQ:Caribbean Netherlands,BR:Brazil,BS:Bahamas,BT:Bhutan,BV:Bouvet Island,BW:Botswana," +
  "BY:Belarus,BZ:Belize,CA:Canada,CC:Cocos (Keeling) Islands,CD:Congo (Democratic Republic),CF:Central African Republic," +
  "CG:Congo,CH:Switzerland,CI:Côte d'Ivoire,CK:Cook Islands,CL:Chile,CM:Cameroon,CN:China,CO:Colombia," +
  "CR:Costa Rica,CU:Cuba,CV:Cabo Verde,CW:Curaçao,CX:Christmas Island,CY:Cyprus,CZ:Czechia,DE:Germany," +
  "DJ:Djibouti,DK:Denmark,DM:Dominica,DO:Dominican Republic,DZ:Algeria,EC:Ecuador,EE:Estonia,EG:Egypt," +
  "EH:Western Sahara,ER:Eritrea,ES:Spain,ET:Ethiopia,FI:Finland,FJ:Fiji,FK:Falkland Islands,FM:Micronesia," +
  "FO:Faroe Islands,FR:France,GA:Gabon,GB:United Kingdom,GD:Grenada,GE:Georgia,GF:French Guiana," +
  "GG:Guernsey,GH:Ghana,GI:Gibraltar,GL:Greenland,GM:Gambia,GN:Guinea,GP:Guadeloupe,GQ:Equatorial Guinea," +
  "GR:Greece,GS:South Georgia and the South Sandwich Islands,GT:Guatemala,GU:Guam,GW:Guinea-Bissau," +
  "GY:Guyana,HK:Hong Kong,HM:Heard Island and McDonald Islands,HN:Honduras,HR:Croatia,HT:Haiti,HU:Hungary," +
  "ID:Indonesia,IE:Ireland,IL:Israel,IM:Isle of Man,IN:India,IO:British Indian Ocean Territory," +
  "IQ:Iraq,IR:Iran,IS:Iceland,IT:Italy,JE:Jersey,JM:Jamaica,JO:Jordan,JP:Japan,KE:Kenya,KG:Kyrgyzstan," +
  "KH:Cambodia,KI:Kiribati,KM:Comoros,KN:Saint Kitts and Nevis,KP:North Korea,KR:South Korea,KW:Kuwait," +
  "KY:Cayman Islands,KZ:Kazakhstan,LA:Laos,LB:Lebanon,LC:Saint Lucia,LI:Liechtenstein,LK:Sri Lanka," +
  "LR:Liberia,LS:Lesotho,LT:Lithuania,LU:Luxembourg,LV:Latvia,LY:Libya,MA:Morocco,MC:Monaco,MD:Moldova," +
  "ME:Montenegro,MF:Saint Martin (French part),MG:Madagascar,MH:Marshall Islands,MK:North Macedonia," +
  "ML:Mali,MM:Myanmar,MN:Mongolia,MO:Macao,MP:Northern Mariana Islands,MQ:Martinique,MR:Mauritania," +
  "MS:Montserrat,MT:Malta,MU:Mauritius,MV:Maldives,MW:Malawi,MX:Mexico,MY:Malaysia,MZ:Mozambique," +
  "NA:Namibia,NC:New Caledonia,NE:Niger,NF:Norfolk Island,NG:Nigeria,NI:Nicaragua,NL:Netherlands," +
  "NO:Norway,NP:Nepal,NR:Nauru,NU:Niue,NZ:New Zealand,OM:Oman,PA:Panama,PE:Peru,PF:French Polynesia," +
  "PG:Papua New Guinea,PH:Philippines,PK:Pakistan,PL:Poland,PM:Saint Pierre and Miquelon,PN:Pitcairn," +
  "PR:Puerto Rico,PS:Palestine,PT:Portugal,PW:Palau,PY:Paraguay,QA:Qatar,RE:Réunion,RO:Romania,RS:Serbia," +
  "RU:Russia,RW:Rwanda,SA:Saudi Arabia,SB:Solomon Islands,SC:Seychelles,SD:Sudan,SE:Sweden,SG:Singapore," +
  "SH:Saint Helena,SI:Slovenia,SJ:Svalbard and Jan Mayen,SK:Slovakia,SL:Sierra Leone,SM:San Marino," +
  "SN:Senegal,SO:Somalia,SR:Suriname,SS:South Sudan,ST:Sao Tome and Principe,SV:El Salvador," +
  "SX:Sint Maarten (Dutch part),SY:Syria,SZ:Eswatini,TC:Turks and Caicos Islands,TD:Chad,TF:French Southern Territories," +
  "TG:Togo,TH:Thailand,TJ:Tajikistan,TK:Tokelau,TL:Timor-Leste,TM:Turkmenistan,TN:Tunisia,TO:Tonga," +
  "TR:Turkey,TT:Trinidad and Tobago,TV:Tuvalu,TW:Taiwan,TZ:Tanzania,UA:Ukraine,UG:Uganda,UM:United States Minor Outlying Islands," +
  "US:United States,UY:Uruguay,UZ:Uzbekistan,VA:Holy See,VC:Saint Vincent and the Grenadines,VE:Venezuela," +
  "VG:Virgin Islands (British),VI:Virgin Islands (U.S.),VN:Vietnam,VU:Vanuatu,WF:Wallis and Futuna," +
  "WS:Samoa,YE:Yemen,YT:Mayotte,ZA:South Africa,ZM:Zambia,ZW:Zimbabwe";

export interface CountryOption {
  code: string; // 大写 ISO alpha-2
  name: string;
}

export const COUNTRIES: CountryOption[] = RAW.split(",")
  .map((pair) => {
    const idx = pair.indexOf(":");
    return { code: pair.slice(0, idx), name: pair.slice(idx + 1) };
  })
  .sort((a, b) => a.name.localeCompare(b.name));

export const COUNTRY_NAMES = new Map(COUNTRIES.map((c) => [c.code, c.name]));

/** 展示名：目录内返回英文名，未知码原样返回（历史数据不丢）。 */
export function countryLabel(code: string): string {
  return COUNTRY_NAMES.get(code) ?? code;
}

/** 解析存量 country JSON（["US","DE"] / 大小写混合 / 非法 JSON）为去重大写码数组。
 * 非法 JSON 返回 []（与服务端「空/NULL=不限」语义一致，编辑器呈现为未选择，保存即覆盖为合法值）。 */
export function parseCountryCodes(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  try {
    const o = JSON.parse(raw);
    if (!Array.isArray(o)) return [];
    return [
      ...new Set(
        o.filter((c): c is string => typeof c === "string" && /^[A-Za-z]{2}$/.test(c)).map((c) => c.toUpperCase()),
      ),
    ].sort();
  } catch {
    return [];
  }
}

/** 序列化为存储格式：大写码数组 JSON；空数组 → ""（提交时由 fieldValue 转 null=不限）。 */
export function countryCodesToJson(codes: string[]): string {
  const clean = [...new Set(codes.map((c) => c.toUpperCase()))].sort();
  return clean.length === 0 ? "" : JSON.stringify(clean);
}
