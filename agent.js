// [AI 01] Codex 辅助实现。读取逗号分隔文本或从电子表格复制的制表符文本。
"use strict";
function parse(text) {
  if (text.length > 2000000) throw Error("请使用 2 MB 以内的小表。");
  text = text.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
  const sep = text.split("\n",1)[0].includes("\t") ? "\t" : ",";
  let rows=[], row=[], value="", quoted=false, closed=false;
  for (let i=0;i<=text.length;i++){
    const c=text[i]??"\n";
    if(quoted){
      if(c!=='"') value+=c;
      else if(text[i+1]==='"'){ value+='"'; i++; }
      else {quoted=false;closed=true;}
    } else if(c===sep||c==="\n"){
      row.push(value.trim());value="";closed=false;
      if(c==="\n"){
        if(row.length>1||row[0]) rows.push(row);
        row=[];
      }
    } else if(c==='"'&&!value&&!closed) quoted=true;
    else if(c==='"'||closed) throw Error("请检查引号和分隔符。");
    else value+=c;
    if(row.length>200||rows.length>10001) throw Error("最多分析 10,000 行、200 列。");
  }
  if(quoted) throw Error("引号没有闭合。");
  const heads=rows.shift();
  if(!heads||heads.length<2||!rows.length) throw Error("请提供表头和至少一行数据，至少两列。");
  if(heads.includes("")||new Set(heads).size!==heads.length) throw Error("列名不能为空或重复。");
  const bad=rows.findIndex(r=>r.length!==heads.length);
  if(bad>=0) throw Error("第 "+(bad+1)+" 条记录与表头列数不一致。");
  return {heads,rows};
}

// [AI 02] 每列记录类型、缺失和四分位距离群点。绝不自动修改输入。
const na=x=>/^(?:NA|N\/A|NULL|NAN|缺失)?$/i.test(x);
const pct=x=>(100*x).toFixed(1)+"%";
function profile(name,values){
  const present=values.filter(x=>!na(x)), distinct=new Set(present).size;
  const numeric=present.every(x=>Number.isFinite(Number(x)));
  const binary=distinct===2&&present.every(x=>x==="0"||x==="1");
  let type=!distinct?"全空":distinct===1?"常量":binary?"二元":numeric?"数值":"类别";
  const out={name,type,distinct,missing:values.length-present.length,odd:0,median:"—"};
  if(type==="数值"){
    const sorted=present.map(Number).sort((a,b)=>a-b);
    const q=p=>{let x=(sorted.length-1)*p,i=Math.floor(x);return sorted[i]+(x-i)*((sorted[i+1]??sorted[i])-sorted[i]);};
    const a=q(.25),b=q(.75),span=(b-a)*1.5;
    out.median=+q(.5).toPrecision(5);
    out.odd=sorted.filter(v=>v<a-span||v>b+span).length;
  }
  return out;
}

// [AI 03] 感知目标和数据状态，选择分析工具，按优先级生成可复核建议。
function analyze(text,target,goal){
  const {heads,rows}=parse(text), n=rows.length;
  const t=heads.indexOf(target), y=rows.map(r=>r[t]);
  const stats=heads.map((h,i)=>profile(h,rows.map(r=>r[i])));
  const dup=n-new Set(rows.map(r=>JSON.stringify(r))).size;
  const missing=stats.reduce((a,c)=>a+c.missing,0);
  const steps=["结构校验","字段画像"], actions=[];
  const wantsY=/标签|比例|类别|建模|泄漏|分层|分布|预测|分类|综合|全部|全面|目标|风险/.test(goal);
  const wantsQ=/缺失|空值|异常|质量|重复|预处理|清洗|建模|综合|全部|全面|离群|风险/.test(goal);
  if(!wantsY&&!wantsQ) throw Error("支持的任务包括缺失、异常、重复、标签分布、建模检查。请换一种表述。");
  if(dup) actions.push("有 "+dup+" 条重复记录。划分前核实样本来源，必要时按对象分组。");
  let balance="",positive=null;
  if(wantsY){
    steps.push("标签核验");
    if(t<0) throw Error("请检查标签名，当前表头中找不到该列。");
    if(y.some(na))actions.push("标签有 "+stats[t].missing+" 个缺失。先核实结局，不要插补标签。");
    if(stats[t].type!=="二元"){
      balance="标签无法按 0 和 1 分层";
      actions.push("暂停二分类建模，核对标签编码和类别数。");
    }else{
      const pos=y.filter(x=>x==="1").length,neg=y.filter(x=>x==="0").length;
      positive=pos/(pos+neg);
      balance="正类 "+pos+" 例，负类 "+neg+" 例，正类占有效标签的 "+pct(positive);
      steps.push("分层可行性","标签副本排查");
      const minority=Math.min(pos,neg);
      actions.push(minority<8?"少数类仅 "+minority+" 例，按 7:3 划分后训练集可能不足以做五折验证。请核实各折人数。":"建议按标签分层划分，检查每折是否都有两类样本。");
      for(let j=0;j<heads.length;j++){
        if(j===t) continue;
        const pairs=rows.filter(r=>!na(r[t]));
        if([0,1].some(k=>pairs.every(r=>r[j]===String(Number(r[t])^k)))){
          actions.unshift(heads[j]+" 与有效标签完全相同或相反。请先排查标签泄漏。");
        }
      }
    }
  }
  if(wantsQ){
    steps.push("缺失与离群检查");
    for(const c of stats){
      if(c.name===target)continue;
      if(c.distinct<=1)actions.push(c.name+" 为"+c.type+"列，核实后可移除。");
      else if(c.missing)actions.push(c.name+" 缺失 "+c.missing+" 项（"+pct(c.missing/n)+"）。在训练折内拟合"+(c.type==="数值"?"中位数":"众数")+"填补。");
      if(c.odd) actions.push(c.name+" 有 "+c.odd+" 个值超出 1.5 倍四分位距界限。先查单位和记录，保留原始值。");
    }
    if(!missing&&!dup&&!stats.some(c=>c.odd||c.distinct<=1))actions.push("未检出缺失、重复、常量或四分位距离群值。仍需核对字段含义和测量时间。");
  }
  steps.push("汇总建议");
  return {goal,target,n,columns:heads.length,missing,dup,positive,balance,stats,steps,actions};
}

// [AI 04] 独立导出规则引擎，供离线单元测试调用。
if(typeof module!=="undefined")module.exports={parse,profile,analyze};
