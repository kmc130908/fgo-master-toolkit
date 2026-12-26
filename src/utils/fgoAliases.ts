import type { MasterEquip, MasterServant } from "../types";

/**
 * CN FGO community slang / nickname dictionary for CEs.
 * Maps canonical official keywords or CE IDs -> array of popular aliases.
 */
const CE_ALIAS_RULES: { matchName?: string; id?: number; aliases: string[] }[] = [
  { matchName: "黑之圣杯", aliases: ["黑杯", "黑圣杯", "满破黑杯", "bg"] },
  { matchName: "万华镜", aliases: ["宝石", "宝石翁", "满破宝石", "老宝石", "kscope"] },
  { matchName: "魔道元帅", aliases: ["新宝石", "宝石2", "新宝石翁", "元帅"] },
  { matchName: "虚数魔术", aliases: ["虚数", "小宝石", "75np"] },
  { matchName: "迦勒底午餐时光", aliases: ["午餐", "学妹午餐", "10绊"] },
  { matchName: "迦勒底午茶时光", aliases: ["午茶", "下午茶", "15绊", "助战午茶"] },
  { matchName: "名侦探芙尔摩斯", aliases: ["芙尔摩斯", "福尔摩斯", "qp羁绊"] },
  { matchName: "贝拉·丽莎", aliases: ["贝拉", "小贝拉", "助战qp"] },
  { matchName: "蒙娜·丽莎", aliases: ["蒙娜丽莎", "大芬奇", "qp礼装"] },
  { matchName: "英灵肖像", aliases: ["肖像", "+50", "固定50"] },
  { matchName: "英灵旅装", aliases: ["旅装"] },
  { matchName: "2030年的碎片", aliases: ["2030", "碎片", "欠片", "产星礼装"] },
  { matchName: "宇宙棱镜", aliases: ["棱镜", "宇宙"] },
  { matchName: "苍玉之魔法少女", aliases: ["苍玉", "美游礼装"] },
  { matchName: "黄金相扑", aliases: ["相扑", "岩场所"] },
  { matchName: "圣夜晚餐", aliases: ["醉贞", "圣诞贞德"] },
  { matchName: "空中骑士", aliases: ["空骑", "空姐"] },
  { matchName: "相伴于海风", aliases: ["海风"] },
  { matchName: "天之杯", aliases: ["白杯", "小黑杯"] },
  { matchName: "天之晚餐", aliases: ["天餐"] },
  { matchName: "死灵魔术", aliases: ["死灵", "根性赌狗"] },
  { matchName: "五百年的执着", aliases: ["500年", "五百年"] },
  { matchName: "咕哒咕哒看板娘", aliases: ["看板娘", "嘲讽礼装"] },
  { matchName: "极恶非道", aliases: ["极恶", "嘲讽"] },
  { matchName: "九首牛魔罗王", aliases: ["牛魔王", "牛魔罗王", "红拐礼装"] },
  { matchName: "黄金捕鲤图", aliases: ["鲤鱼图", "鲤鱼", "出星礼装"] },
  { matchName: "慈悲无者", aliases: ["慈悲", "退场充能"] },
  { matchName: "卡姆兰之战", aliases: ["卡姆兰", "退场充能"] },
  { matchName: "熔岩巧克力蛋糕", aliases: ["熔岩", "神性特攻"] },
  { matchName: "甜蜜水晶", aliases: ["无敌贯通礼装", "甜水"] },
  { matchName: "起源弹", aliases: ["术特攻", "无敌贯通"] },
  { matchName: "老成之翁", aliases: ["老成", "嘲讽"] },
  { matchName: "迦勒底之人", aliases: ["所罗门礼装", "混沌七骑20"] },
  { matchName: "异星之神", aliases: ["星恶20", "异星神"] },
  { matchName: "献给幸福的新娘", aliases: ["秩序女20", "新娘"] },
  { matchName: "至诚的一针", aliases: ["灵衣20", "一针"] },
  { matchName: "秘密任务", aliases: ["骑20", "秘密"] },
  { matchName: "手稿之翼", aliases: ["术20", "手稿"] },
  { matchName: "检查报告", aliases: ["秩序善20", "报告"] },
  { matchName: "迦勒底之晨", aliases: ["活人20", "晨"] },
  { matchName: "来自NFF的爱", aliases: ["兽科20", "nff"] },
  { matchName: "逆堕つ泥雨", aliases: ["泥雨", "小黑杯"] },
  { matchName: "逆坠的泥雨", aliases: ["泥雨", "小黑杯"] },
  { matchName: "海洋飞行员", aliases: ["海飞", "水飞"] },
  { matchName: "缝合怪", aliases: ["蓝黑杯"] },
  { matchName: "幻想的公主", aliases: ["白黑杯"] },
  { matchName: "轨迹的尽头", aliases: ["轨迹"] },
  { matchName: "旅途的开始", aliases: ["友情点", "+75"] },
];

/**
 * CN FGO community slang / nickname dictionary for Servants.
 * Keyed by exact Atlas Academy servant ID (verified against CN master data), with expected name & class comments.
 */
export const SERVANT_ALIAS_BY_ID: Record<number, string[]> = {
  800100: ["学妹", "盾娘", "玛修", "帕拉丁", "奥尔特瑙斯", "mash"], // 玛修·基列莱特 [shielder]
  100100: ["呆毛", "蓝呆", "呆毛王", "剑呆", "亚瑟王", "saber"], // 阿尔托莉雅·潘德拉贡 [saber]
  100200: ["黑呆", "无毛", "黑saber"], // 阿尔托莉雅·潘德拉贡〔Alter〕 [saber]
  100500: ["红尼禄", "尼禄", "皇帝"], // 尼禄·克劳狄乌斯 [saber]
  100600: ["嫁王", "花嫁", "花嫁尼禄"], // 尼禄·克劳狄乌斯〔新娘〕 [saber]
  100800: ["飞哥", "齐格飞", "对不起"], // 齐格飞 [saber]
  100900: ["小莫", "莫德雷德"], // 莫德雷德 [saber]
  101300: ["胖子", "凯撒", "恺撒"], // 盖乌斯·尤利乌斯·恺撒 [saber]
  101700: ["宫本武藏", "剑武藏", "武藏"], // 宫本武藏 [saber]
  101800: ["大王", "阿蒂拉"], // 阿蒂拉 [saber]
  102700: ["冲田", "总司", "樱saber"], // 冲田总司 [saber]
  103300: ["齐格鲁德", "眼镜"], // 齐格鲁德 [saber]
  103700: ["红阎魔", "麻雀"], // 红阎魔 [saber]
  104600: ["伊吹", "剑伊吹"], // 伊吹童子 [saber]
  104900: ["村正", "士郎", "千子村正", "老头"], // 千子村正 [saber]
  200100: ["红a", "卫宫", "核弹剑仙", "emiya"], // 卫宫 [archer]
  200200: ["闪闪", "金闪闪", "英雄王", "gil"], // 吉尔伽美什 [archer]
  200300: ["绿茶", "罗宾汉"], // 罗宾汉 [archer]
  201200: ["二姐", "尤瑞艾莉"], // 尤瑞艾莉 [archer]
  201300: ["大英雄", "自爆弓", "阿拉什", "stella"], // 阿拉什 [archer]
  202000: ["弓凛", "伊什塔尔", "远坂凛"], // 伊什塔尔 [archer]
  202300: ["莫里亚蒂", "教授", "老福宿敌"], // 詹姆斯·莫里亚蒂 [archer]
  202600: ["弓呆", "水呆", "水呆毛"], // 阿尔托莉雅·潘德拉贡 [archer]
  203200: ["泳装贞德", "弓贞", "海豚"], // 贞德 [archer]
  203800: ["超人熊", "俄里翁", "冠位弓"], // 超人俄里翁 [archer]
  204900: ["水巴格斯特", "水妖高", "udk"], // ＵＤＫ－巴格斯特 [archer]
  205000: ["托勒密", "老登", "双形态弓"], // 托勒密 [archer]
  300100: ["大狗", "狗哥", "库丘林"], // 库·丘林 [lancer]
  300800: ["小恩", "恩奇都"], // 恩奇都 [lancer]
  301300: ["师匠", "斯卡哈", "枪师匠"], // 斯卡哈 [lancer]
  301900: ["黑枪呆", "黑乳上"], // 阿尔托莉雅·潘德拉贡〔Alter〕 [lancer]
  302000: ["白枪呆", "乳上", "枪呆"], // 阿尔托莉雅·潘德拉贡 [lancer]
  302400: ["枪狐", "水狐", "泳装玉藻前"], // 玉藻前 [lancer]
  303200: ["枪凛", "艾蕾", "埃列什基伽勒"], // 埃列什基伽勒 [lancer]
  304800: ["妖兰", "梅柳齐娜", "幼龙", "兰斯洛特"], // 梅柳齐娜 [lancer]
  400100: ["r姐", "美杜莎", "歌果"], // 美杜莎 [rider]
  400300: ["船长", "德雷克"], // 弗朗西斯·德雷克 [rider]
  400600: ["乔老师", "乔尔乔斯"], // 乔尔乔斯 [rider]
  401200: ["拉二", "奥斯曼狄斯", "法老"], // 奥斯曼狄斯 [rider]
  402700: ["骑呆", "黑骑呆", "水黑呆"], // 阿尔托莉雅·潘德拉贡〔Alter〕 [rider]
  403200: ["司马懿", "莱妮丝"], // 司马懿〔莱妮丝〕 [rider]
  403500: ["小芬奇", "骑芬奇"], // 莱昂纳多·达·芬奇 [rider]
  404200: ["哈贝喵", "哈贝特洛特", "小车"], // 哈贝特洛特 [rider]
  404300: ["太公望", "姜子牙"], // 太公望 [rider]
  500100: ["c妈", "美狄亚"], // 美狄亚 [caster]
  500300: ["c狐", "玉藻前", "小玉"], // 玉藻前 [caster]
  500500: ["安徒生", "安日天"], // 汉斯·克里斯蒂安·安徒生 [caster]
  500800: ["梅林", "花之魔术师", "网骗", "merlin"], // 梅林 [caster]
  501800: ["c闪", "贤王", "术闪"], // 吉尔伽美什 [caster]
  501900: ["孔明", "埃尔梅罗", "韦伯", "诸葛孔明"], // 诸葛孔明〔埃尔梅罗Ⅱ世〕 [caster]
  503200: ["水尼禄", "术尼禄"], // 尼禄·克劳狄乌斯 [caster]
  503900: ["cba", "术师匠", "斯卡蒂", "skadi"], // 斯卡哈·斯卡蒂 [caster]
  504300: ["医神", "阿斯克勒庇俄斯"], // 阿斯克勒庇俄斯 [caster]
  504400: ["陈宫", "军师", "核弹陈宫", "发弹机"], // 陈宫 [caster]
  504500: ["c呆", "术呆", "傻巴", "castoria"], // 阿尔托莉雅·卡斯特 [caster]
  505300: ["水摩根", "托内莉可", "雨之魔女", "救世主"], // 雨之魔女梣 [caster]
  505500: ["有珠", "久远寺有珠"], // 久远寺有珠 [caster]
  600500: ["杰克", "开膛手杰克", "女儿"], // 开膛手杰克 [assassin]
  600700: ["杰基尔", "海德"], // 亨利·杰基尔＆海德 [assassin]
  602500: ["王哈", "山之翁", "冠位杀"], // “山中老人” [assassin]
  603700: ["迦摩", "杀迦摩", "小樱"], // 迦摩 [assassin]
  604200: ["杀狐", "光狐", "光之高扬斯卡娅", "koyan"], // 光之高扬斯卡娅 [assassin]
  604700: ["烟雾镜", "特斯卡特利波卡", "黑烟"], // 特斯卡特利波卡 [assassin]
  700100: ["b叔", "赫拉克勒斯", "雪城b叔"], // 赫拉克勒斯 [berserker]
  700200: ["长江", "狂兰"], // 兰斯洛特 [berserker]
  700300: ["吕布"], // 吕布奉先 [berserker]
  700600: ["金时", "坂田金时", "狂金时"], // 坂田金时 [berserker]
  700700: ["大公", "弗拉德"], // 弗拉德三世 [berserker]
  702000: ["黑狗", "狂狗"], // 库·丘林〔Alter〕 [berserker]
  702300: ["奶光", "源赖光"], // 源赖光 [berserker]
  703300: ["狂娜", "阿周那alter", "神周那", "狂周那"], // 阿周那〔Alter〕 [berserker]
  703600: ["水武藏", "狂武藏", "泳装武藏"], // 宫本武藏 [berserker]
  704000: ["摩根", "女王", "morgan"], // 摩根 [berserker]
  704300: ["水伊吹", "泳装伊吹", "狂伊吹"], // 伊吹童子 [berserker]
  704700: ["汇呆", "狂呆", "水c呆", "巴萨卡呆", "兽耳呆", "水术呆"], // 阿尔托莉雅·卡斯特 [berserker]
  705000: ["娄希", "雪女"], // 娄希 [berserker]
  900100: ["白贞", "贞德", "尺贞"], // 贞德 [ruler]
  900200: ["天草", "天草四郎"], // 天草四郎 [ruler]
  900500: ["老福", "福尔摩斯"], // 夏洛克·福尔摩斯 [ruler]
  900600: ["政哥哥", "始皇帝", "秦始皇"], // 始皇帝 [ruler]
  901000: ["卑弥呼", "大巫女"], // 卑弥呼 [ruler]
  901400: ["水cba", "尺师匠", "泳装斯卡蒂", "泳装cba"], // 斯卡哈·斯卡蒂 [ruler]
  901700: ["水妖兰", "尺妖兰", "泳装梅柳齐娜"], // 梅柳齐娜 [ruler]
  901800: ["上杉谦信", "尺景虎"], // 上杉谦信 [ruler]
  1000100: ["唇", "热情迷唇"], // Passionlip [alterEgo]
  1000200: ["莉莉丝", "溶解莉莉丝", "melt"], // Meltryllis [alterEgo]
  1000300: ["杀生院", "尼姑"], // 杀生院祈荒 [alterEgo]
  1000900: ["帝王花", "kp"], // Kingprotea [alterEgo]
  1001000: ["道满", "芦屋道满", "林波"], // 芦屋道满 [alterEgo]
  1001100: ["巴泽特", "反击拳"], // 马纳南·麦克·利尔〔巴泽特〕 [alterEgo]
  1001600: ["提妈", "提亚马特"], // 幼体／提亚马特 [alterEgo]
  1100100: ["小安", "安哥拉曼纽"], // 安哥拉曼纽 [avenger]
  1100200: ["伯爵", "岩窟王", "爱德蒙", "唐泰斯"], // 岩窟王 [avenger]
  1100300: ["黑贞", "黑贞德", "仇贞"], // 贞德〔Alter〕 [avenger]
  1100900: ["仇凛", "太空伊什塔尔", "宇宙凛", "spishtar"], // 太空伊什塔尔 [avenger]
  1101100: ["水迦摩", "仇迦摩", "泳装迦摩"], // 迦摩 [avenger]
  1101500: ["仇尼托", "尼托alter"], // 尼托克丽丝〔Alter〕 [avenger]
  1101600: ["水小黑", "克洛伊", "仇小黑"], // 克洛伊·冯·爱因兹贝伦 [avenger]
  1101700: ["新伯爵", "基督山"], // 岩窟王　基督山 [avenger]
  2300100: ["bb", "紫发恶魔"], // BB [moonCancer]
  2300200: ["水bb", "泳装bb", "锁卡"], // BB [moonCancer]
  2300300: ["大象", "象头神", "吉娜可"], // 吉娜可·加里吉利 [moonCancer]
  2300500: ["公主", "爱尔奎特", "真祖", "月姬", "arcueid"], // Archetype：Earth [moonCancer]
  2300600: ["迪拜bb", "黄金bb"], // ＢＢ迪拜 [moonCancer]
  2300900: ["学姐", "希耶尔", "ciel"], // 谜之代行者C.I.E.L [moonCancer]
  2500100: ["阿比", "阿比盖尔"], // 阿比盖尔·威廉姆斯 [foreigner]
  2500200: ["北斋", "葛饰北斋"], // 葛饰北斋 [foreigner]
  2500400: ["杨贵妃", "阿环"], // 杨贵妃 [foreigner]
  2500600: ["梵高", "向日葵"], // 梵高 [foreigner]
  2500900: ["暗狐", "暗之高扬斯卡娅", "暗高扬"], // 暗之高扬斯卡娅 [foreigner]
  2501100: ["库库尔坎", "库库", "玉米", "kuku"], // 库库尔坎 [foreigner]
  2501400: ["青子", "苍崎青子", "魔法使", "超级青子", "aoko"], // 苍崎青子 [foreigner]
  2800100: ["奥伯龙", "蛾子", "虫子", "oberon", "终结者"], // 奥伯龙 [pretender]
  2800300: ["旧梅", "阿瓦隆女士", "旧梅林", "普梅", "妹林", "proto梅林"], // 阿瓦隆女士 [pretender]
  2800400: ["九纹龙", "水浒龙娘"], // 九纹龙伊丽莎 [pretender]
  2800600: ["妖崔", "水妖崔", "凯特库"], // 凯特·库·米可科尔 [pretender]
  2801000: ["但丁"], // 但丁·阿利吉耶里 [pretender]
  3300100: ["兽尼禄", "德拉科", "draco"], // 所多玛之兽／德拉科 [beast]
  3300200: ["兽艾蕾", "泳装艾蕾", "太空艾蕾"], // 埃列什基伽勒 [beastEresh]
  4000100: ["所长", "奥尔加玛丽", "u奥尔加玛丽", "olga"], // Ｕ－奥尔加玛丽 [unBeastOlgaMarie]
};

const SERVANT_ALIAS_BY_NAME: { match: string; aliases: string[] }[] = [
  { match: "芭万·希", aliases: ["妖崔", "崔斯坦"] },
  { match: "巴格斯特", aliases: ["妖高", "高文"] },
  { match: "阿尔托莉雅", aliases: ["呆毛", "saber"] },
  { match: "高扬斯卡娅", aliases: ["狐狸", "高扬"] },
  { match: "斯卡哈·斯卡蒂", aliases: ["cba", "师匠", "斯卡蒂"] },
  { match: "奥尔加玛丽", aliases: ["所长", "u所长"] },
];

/** Check if every character of `needle` appears in order in `haystack` (e.g. "黑杯" -> "黑之圣杯"). */
export function isSubsequenceMatch(needle: string, haystack: string): boolean {
  if (!needle || needle.length < 2 || needle.length > 10) return false;
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) {
    if (haystack[j] === needle[i]) i++;
  }
  return i === needle.length;
}

export function getServantAliases(svt: MasterServant): string[] {
  const out: string[] = [];
  const byId = SERVANT_ALIAS_BY_ID[svt.id];
  if (byId) out.push(...byId);
  for (const r of SERVANT_ALIAS_BY_NAME) {
    if (svt.name.includes(r.match) || svt.cnName.includes(r.match)) {
      out.push(...r.aliases);
    }
  }
  return out;
}

export function getCeAliases(ce: MasterEquip): string[] {
  const out: string[] = [];
  for (const r of CE_ALIAS_RULES) {
    if ((r.id && ce.id === r.id) || (r.matchName && ce.name.includes(r.matchName))) {
      out.push(...r.aliases);
    }
  }
  return out;
}

export function matchesServantSearch(svt: MasterServant, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const name = svt.name.toLowerCase();
  const cnName = (svt.cnName || "").toLowerCase();
  if (
    name.includes(q) ||
    cnName.includes(q) ||
    String(svt.collectionNo).includes(q) ||
    String(svt.id).includes(q)
  ) {
    return true;
  }
  const aliases = getServantAliases(svt);
  // Only match when an alias contains the user's query (never reverse `q.includes(a)` which lets "黑贞德" falsely match "贞德") (R08)
  if (aliases.some((a) => a.toLowerCase().includes(q))) {
    return true;
  }
  // Subsequence fallback for CJK shorthand (e.g. "黑贞" -> "黑...贞...", "呆毛")
  if (/[\u4e00-\u9fff]/.test(q) && (isSubsequenceMatch(q, name) || isSubsequenceMatch(q, cnName))) {
    return true;
  }
  return false;
}

export function matchesCeSearch(
  ce: MasterEquip,
  rawQuery: string,
  extraText = ""
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const name = ce.name.toLowerCase();
  const detail = (ce.detail || "").toLowerCase();
  const extra = extraText.toLowerCase();
  if (
    name.includes(q) ||
    detail.includes(q) ||
    extra.includes(q) ||
    String(ce.collectionNo).includes(q)
  ) {
    return true;
  }
  const aliases = getCeAliases(ce);
  if (aliases.some((a) => a.toLowerCase().includes(q) || q.includes(a.toLowerCase()))) {
    return true;
  }
  // CJK subsequence match on CE name (e.g. "黑杯" -> "黑之圣杯", "午茶" -> "迦勒底午茶时光")
  if (/[\u4e00-\u9fff]/.test(q) && isSubsequenceMatch(q, name)) {
    return true;
  }
  return false;
}
