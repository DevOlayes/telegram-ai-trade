import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { createHmac,timingSafeEqual } from "node:crypto";
import { db } from "@/lib/nexora/core.server";
const workerEnv=env as unknown as {TELEGRAM_BOT_TOKEN?:string};
function verify(initData:string,token:string):Record<string,string>|null{
 if(!initData||initData.length>8192)return null;
 const p=new URLSearchParams(initData),hash=p.get("hash");if(!hash||!/^[a-f0-9]{64}$/i.test(hash))return null;
 const date=Number(p.get("auth_date"));if(!Number.isFinite(date)||date>Date.now()/1000+60||Date.now()/1000-date>86400)return null;
 const check=[...p.entries()].filter(([k])=>k!=="hash").sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+"="+v).join("\n");
 const key=createHmac("sha256","WebAppData").update(token).digest(),actual=createHmac("sha256",key).update(check).digest(),given=Buffer.from(hash,"hex");
 if(actual.length!==given.length||!timingSafeEqual(actual,given))return null;
 return Object.fromEntries(p.entries());
}
export const Route=createFileRoute("/api/miniapp/overview")({server:{handlers:{POST:async({request})=>{
 const token=workerEnv.TELEGRAM_BOT_TOKEN;if(!token)return Response.json({error:"Telegram authentication is not configured."},{status:503});
 let input:{initData?:unknown};try{input=await request.json() as typeof input}catch{return Response.json({error:"Invalid request."},{status:400})}
 const verified=verify(typeof input.initData==="string"?input.initData:"",token);if(!verified)return Response.json({error:"Telegram session is invalid or expired. Reopen LEXORA from Telegram."},{status:401});
 let tg:{id?:number;first_name?:string};try{tg=JSON.parse(verified.user||"{}") as typeof tg}catch{return Response.json({error:"Telegram user details are invalid."},{status:401})}
 if(!Number.isSafeInteger(tg.id)||Number(tg.id)<=0)return Response.json({error:"Telegram account could not be verified."},{status:401});
 try{
 const {data:user,error:userError}=await db().from("users").select("id,first_name,referral_code,status").eq("telegram_id",tg.id).maybeSingle();
 if(userError)throw userError;if(!user)return Response.json({error:"Your LEXORA account was not found. Start the bot first, then reopen the Mini App."},{status:404});
 const [b,t,r,w,d,wd,tx]=await Promise.all([db().from("balances").select("balance,bonus,profit,referral_balance").eq("user_id",user.id).maybeSingle(),db().from("trades").select("id,symbol,direction,amount,entry_price,current_price,pnl,status,result,opened_at,expires_at,settled_at,duration_minutes").eq("user_id",user.id).order("opened_at",{ascending:false}).limit(50),db().from("referrals").select("status").eq("referrer_id",user.id),db().from("referral_rewards").select("amount").eq("user_id",user.id),db().from("deposits").select("id,amount,unique_amount,status,tx_hash,created_at,credited_at").eq("user_id",user.id).order("created_at",{ascending:false}).limit(10),db().from("withdrawals").select("id,amount,status,service_fee_amount,service_fee_status,created_at,updated_at").eq("user_id",user.id).order("created_at",{ascending:false}).limit(10),db().from("transactions").select("id,kind,amount,balance_after,note,created_at").eq("user_id",user.id).order("created_at",{ascending:false}).limit(20)]);
 for(const x of [b,t,r,w,d,wd,tx])if(x.error)throw x.error;
 const refs=r.data??[],rewards=w.data??[];
 const trades=(t.data??[]) as Array<Record<string,unknown>>;const settled=trades.filter(x=>x.status==="settled");const wins=settled.filter(x=>x.result==="win").length;const losses=settled.filter(x=>x.result==="loss").length;const netPnl=settled.reduce((sum,x)=>sum+Number(x.pnl??0),0);
 return Response.json({user:{firstName:user.first_name||tg.first_name||"Trader",referralCode:user.referral_code},balance:b.data??{balance:0,bonus:0,profit:0,referral_balance:0},referrals:{invited:refs.length,active:refs.filter((x:{status:string})=>x.status==="active").length,rewards:rewards.reduce((s:number,x:{amount:number})=>s+Number(x.amount||0),0)},tradeStats:{sampleSize:trades.length,wins,losses,netPnl},deposits:(d.data??[]).map((x:Record<string,unknown>)=>({id:String(x.id),amount:Number(x.amount??0),uniqueAmount:Number(x.unique_amount??0),status:String(x.status??""),txHash:x.tx_hash==null?null:String(x.tx_hash),createdAt:String(x.created_at??""),creditedAt:x.credited_at==null?null:String(x.credited_at)})),withdrawals:(wd.data??[]).map((x:Record<string,unknown>)=>({id:String(x.id),amount:Number(x.amount??0),status:String(x.status??""),feeAmount:Number(x.service_fee_amount??0),feeStatus:String(x.service_fee_status??""),createdAt:String(x.created_at??""),updatedAt:String(x.updated_at??"")})),transactions:(tx.data??[]).map((x:Record<string,unknown>)=>({id:String(x.id),kind:String(x.kind??""),amount:Number(x.amount??0),balanceAfter:Number(x.balance_after??0),note:x.note==null?"":String(x.note),createdAt:String(x.created_at??"")})),trades:trades.map(x=>({id:String(x.id),direction:String(x.direction??""),symbol:String(x.symbol??""),amount:Number(x.amount??0),entryPrice:Number(x.entry_price??0),currentPrice:Number(x.current_price??0),pnl:x.pnl==null?null:Number(x.pnl),status:String(x.status??""),result:x.result==null?null:String(x.result),openedAt:String(x.opened_at??""),expiresAt:String(x.expires_at??""),settledAt:x.settled_at==null?null:String(x.settled_at),durationMinutes:Number(x.duration_minutes??0)}))},{headers:{"Cache-Control":"no-store","Pragma":"no-cache"}});
 }catch(e){console.error("LEXORA Mini App overview failed",e);return Response.json({error:"We couldn't load your account right now. Please try again."},{status:500,headers:{"Cache-Control":"no-store"}})}
}}}});
