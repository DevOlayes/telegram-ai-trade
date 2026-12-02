import { createFileRoute } from "@tanstack/react-router";
import { authenticateMiniApp } from "@/lib/nexora/miniapp-auth.server";
import { db } from "@/lib/nexora/core.server";

const CAMPAIGN_KEY = "christmas-fever-2026";
const START = "2026-12-02T00:00:00.000Z";
const END = "2027-01-01T00:00:00.000Z";
const DAILY_REWARD = 0.25;

type Mission = {
  key: string;
  title: string;
  description: string;
  poolKey: string;
  amount: number;
  rewardType: "bonus" | "cash";
  eligible: boolean;
  claimed: boolean;
  progress: number;
  target: number;
};

async function getCampaignState(userId: string) {
  const [tradesResult, depositsResult, claimsResult, poolsResult, allTradesResult] = await Promise.all([
    db().from("trades").select("id,user_id,status,settled_at,opened_at").eq("user_id", userId).eq("status", "settled").gte("settled_at", START).lt("settled_at", END).order("settled_at", { ascending: true }).limit(1000),
    db().from("deposits").select("id,amount,status,created_at,credited_at").eq("user_id", userId).eq("status", "credited").order("credited_at", { ascending: true }).limit(1000),
    db().from("christmas_reward_claims").select("reward_key,pool_key,amount,reward_type,status,created_at").eq("campaign_key", CAMPAIGN_KEY).eq("user_id", userId).order("created_at", { ascending: false }).limit(100),
    db().from("christmas_reward_pools").select("pool_key,label,reward_type,budget,awarded").order("pool_key"),
    db().from("trades").select("user_id,settled_at").eq("status", "settled").gte("settled_at", START).lt("settled_at", END).limit(10000),
  ]);
  for (const result of [tradesResult,depositsResult,claimsResult,poolsResult,allTradesResult]) {
    if (result.error) throw result.error;
  }
  const trades = tradesResult.data ?? [];
  const tradeDays = [...new Set(trades.map((t: {settled_at:string}) => String(t.settled_at).slice(0,10)))].sort();
  const deposits = depositsResult.data ?? [];
  const firstEverDeposit = deposits[0] ?? null;
  const firstDepositEligible = Boolean(firstEverDeposit &&
    String(firstEverDeposit.credited_at ?? firstEverDeposit.created_at) >= START &&
    String(firstEverDeposit.credited_at ?? firstEverDeposit.created_at) < END &&
    Number(firstEverDeposit.amount) >= 10);
  const claimed = new Set((claimsResult.data ?? []).map((c: {reward_key:string}) => c.reward_key));
  const missions: Mission[] = [];
  const add = (mission: Omit<Mission, "claimed">) => missions.push({...mission,claimed:claimed.has(mission.key)});
  const chestMilestones = [
    {days:3,amount:1},{days:7,amount:3},{days:12,amount:5},
  ];
  for (const m of chestMilestones) add({
    key:`chest-${m.days}-days`,title:`Mystery Chest · ${m.days} days`,
    description:`Complete settled trades on ${m.days} different days to unlock a Christmas chest.`,
    poolKey:"mystery_chests",amount:m.amount,rewardType:"bonus",
    eligible:tradeDays.length>=m.days,progress:Math.min(tradeDays.length,m.days),target:m.days,
  });
  const consistencyMilestones = [
    {days:3,amount:2},{days:7,amount:5},{days:14,amount:10},
  ];
  for (const m of consistencyMilestones) add({
    key:`consistency-${m.days}-days`,title:`Consistency · ${m.days} trading days`,
    description:`Build a ${m.days}-day trading habit. Only one settled trade per day is needed for progress.`,
    poolKey:"trading_consistency",amount:m.amount,rewardType:"bonus",
    eligible:tradeDays.length>=m.days,progress:Math.min(tradeDays.length,m.days),target:m.days,
  });
  const today = new Date().toISOString().slice(0,10);
  const missionDays = [...new Set([...tradeDays,today])].sort();
  for (const day of missionDays) {
    const eligible = tradeDays.includes(day);
    add({
      key:`daily-${day}`,title:day===today?"Today's Christmas mission":`Daily mission · ${day}`,
      description:"Complete at least one settled trade on this day. One daily reward is available; extra trades do not increase this reward.",
      poolKey:"daily_missions",amount:DAILY_REWARD,rewardType:"bonus",
      eligible,progress:eligible?1:0,target:1,
    });
  }
  add({
    key:"first-deposit",title:"First verified deposit",
    description:"Optional mission: your first-ever confirmed USDT deposit of at least $10 during the campaign unlocks a promotional reward. Depositing is not required for other missions.",
    poolKey:"first_deposit",amount:5,rewardType:"bonus",
    eligible:firstDepositEligible,progress:firstDepositEligible?1:0,target:1,
  });
  const poolRows = (poolsResult.data ?? []) as Array<Record<string,unknown>>;
  const userTrades = trades.length;
  const allByUser = new Map<string,{days:Set<string>;trades:number;firstDay:string}>();
  for (const t of allTradesResult.data ?? []) {
    const id=String(t.user_id),day=String(t.settled_at ?? "").slice(0,10);
    if(!allByUser.has(id))allByUser.set(id,{days:new Set(),trades:0,firstDay:day});
    const row=allByUser.get(id)!;row.days.add(day);row.trades++;if(day<row.firstDay)row.firstDay=day;
  }
  const allRanked = [...allByUser.entries()].map(([id,v])=>({id,days:v.days.size,trades:v.trades,firstDay:v.firstDay}))
    .sort((a,b)=>b.days-a.days||a.firstDay.localeCompare(b.firstDay)||a.id.localeCompare(b.id));
  const ranked = allRanked.slice(0,10);
  const ids=ranked.map(r=>r.id);
  const userRows=ids.length?(await db().from("users").select("id,first_name,username").in("id",ids)).data??[]:[];
  const labels=new Map(userRows.map((u:Record<string,unknown>)=>[String(u["id"]),String(u["username"]?("@"+u["username"]):u["first_name"]||"LEXORA Trader")]));
  const leaderboard=ranked.map((r,i)=>({rank:i+1,label:labels.get(r.id)??"LEXORA Trader",tradingDays:r.days,settledTrades:r.trades,isYou:r.id===userId}));
  const youRank=allRanked.findIndex(r=>r.id===userId);
  const poolTotals=poolRows.reduce<{budget:number;awarded:number}>((acc,p)=>{acc.budget+=Number(p["budget"]??0);acc.awarded+=Number(p["awarded"]??0);return acc;},{budget:0,awarded:0});
  const now=Date.now();
  return {
    campaign:{key:CAMPAIGN_KEY,name:"Christmas Fever",startsAt:START,endsAt:END,status:now>=Date.parse(START)&&now<Date.parse(END)?"active":now<Date.parse(START)?"upcoming":"ended",budget:7000,allocated:poolTotals.budget,awarded:poolTotals.awarded},
    progress:{tradingDays:tradeDays.length,settledTrades:userTrades,verifiedDeposits:deposits.length,firstDepositEligible,rank:youRank>=0?youRank+1:null},
    missions,
    pools:poolRows.map(p=>({key:String(p["pool_key"]),label:String(p["label"]),type:String(p["reward_type"]),budget:Number(p["budget"]),awarded:Number(p["awarded"])})),
    leaderboard,
    claims:(claimsResult.data??[]).map((c:Record<string,unknown>)=>({key:String(c["reward_key"]),amount:Number(c["amount"]),type:String(c["reward_type"]),createdAt:String(c["created_at"])})),
  };
}

export const Route = createFileRoute("/api/miniapp/christmas")({
  server: { handlers: {
    POST: async ({request}) => {
      let input:{initData?:unknown;action?:unknown;rewardKey?:unknown};
      try{input=await request.json() as typeof input;}catch{return Response.json({error:"Invalid request."},{status:400});}
      const auth=await authenticateMiniApp(typeof input.initData==="string"?input.initData:"");
      if(!auth.ok)return Response.json({error:auth.error},{status:auth.status});
      try{
        const state=await getCampaignState(auth.user.id);
        if(input.action==="claim"){
          if(state.campaign.status!=="active")return Response.json({error:"Christmas Fever is not currently accepting claims."},{status:409});
          const key=typeof input.rewardKey==="string"?input.rewardKey:"";
          const mission=state.missions.find(m=>m.key===key);
          if(!mission)return Response.json({error:"That Christmas reward is not available."},{status:404});
          if(mission.claimed)return Response.json({error:"You have already claimed this reward."},{status:409});
          if(!mission.eligible)return Response.json({error:"Complete the mission before claiming its reward."},{status:409});
          const claim=await db().claimChristmasRewardAtomic({
            id:crypto.randomUUID(),campaignKey:CAMPAIGN_KEY,userId:auth.user.id,
            rewardKey:mission.key,poolKey:mission.poolKey,amount:mission.amount,rewardType:mission.rewardType,
          });
          if(!claim)return Response.json({error:"This reward has already been claimed or its allocated pool has been exhausted."},{status:409});
          const updated=await getCampaignState(auth.user.id);
          return Response.json({ok:true,claimed:{key:mission.key,amount:mission.amount,type:mission.rewardType},campaign:updated});
        }
        return Response.json({ok:true,campaign:state},{headers:{"Cache-Control":"no-store"}});
      }catch(error){
        console.error("Christmas Fever request failed",error);
        return Response.json({error:"Christmas Fever is temporarily unavailable. Please try again."},{status:500});
      }
    },
  }},
});
