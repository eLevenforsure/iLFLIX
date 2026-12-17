import 'dotenv/config';
import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(ROOT, 'public')));
const JWT_SECRET = process.env.JWT_SECRET || 'dev-only-change-me';

const UserSchema = new mongoose.Schema({
  username: {type:String, required:true}, email:{type:String,required:true,unique:true},
  password:{type:String,required:true}, role:{type:String,default:'user'},
  watchlist:[{type:mongoose.Schema.Types.ObjectId,ref:'Media'}],
  history:[{media:{type:mongoose.Schema.Types.ObjectId,ref:'Media'}, watchedAt:{type:Date,default:Date.now}}]
},{timestamps:true});
const MediaSchema = new mongoose.Schema({
  title:{type:String,required:true}, description:String, poster:String, backdrop:String,
  year:String, type:{type:String,default:'Film'}, genre:[String],
  // Provide only media URLs you own or are licensed to distribute.
  sources:{type:Map,of:String,default:{}}, createdAt:{type:Date,default:Date.now}
},{timestamps:true});
const User=mongoose.model('User',UserSchema);
const Media=mongoose.model('Media',MediaSchema);

const sign = u => jwt.sign({id:u._id,role:u.role},JWT_SECRET,{expiresIn:'30d'});
async function auth(req,res,next){
  try{
    const h=req.headers.authorization||'';
    const token=h.startsWith('Bearer ')?h.slice(7):(req.query.token||'');
    if(!token) return res.status(401).json({message:'Silakan login.'});
    req.claims=jwt.verify(token,JWT_SECRET);
    req.user=await User.findById(req.claims.id);
    if(!req.user) return res.status(401).json({message:'Sesi tidak valid.'});
    next();
  }catch{return res.status(401).json({message:'Sesi tidak valid atau kedaluwarsa.'});}
}
const admin=(req,res,next)=>req.user?.role==='admin'?next():res.status(403).json({message:'Khusus admin.'});
const safeUser=u=>({_id:u._id,username:u.username,email:u.email,role:u.role});
const mediaOut=m=>({...m.toObject(),sources:Object.fromEntries(m.sources||[])});

// Loklok catalog adapter (unofficial upstream; discovery/metadata only).
// Keep the UI and self-hosted media catalog independent from this provider.
const LOKLOK_API=(process.env.LOKLOK_API||'https://ga-mobile-api.loklok.tv/cms/app').replace(/\/$/,'');
const loklokHeaders={
  lang:process.env.LOKLOK_LANG||'en',
  versioncode:process.env.LOKLOK_VERSION_CODE||'999999999',
  clienttype:process.env.LOKLOK_CLIENT_TYPE||'ios17',
  deviceid:process.env.LOKLOK_DEVICE_ID||'nexflix-web-client',
  'Content-Type':'application/json'
};
async function loklokRequest(path,options={}){
  const response=await fetch(`${LOKLOK_API}${path}`,{...options,headers:{...loklokHeaders,...(options.headers||{})}});
  const raw=await response.text();let data;try{data=JSON.parse(raw)}catch{data={raw}};
  if(!response.ok)throw new Error(`Loklok upstream HTTP ${response.status}`);
  return data;
}
function loklokItems(payload){
  const sections=payload?.data?.recommendItems||payload?.data?.items||[];
  const raw=Array.isArray(sections)?sections.flatMap(x=>Array.isArray(x?.media)?x.media:Array.isArray(x?.items)?x.items:[x]):[];
  return raw.filter(Boolean).map(m=>({provider:'loklok',id:m.id,category:m.category??m.domainType??0,
    title:m.title||m.name||'Untitled',poster:m.coverVerticalUrl||m.imageUrl||m.poster||'',
    backdrop:m.coverHorizontalUrl||m.backdrop||'',year:m.releaseTime||m.year||'',
    description:m.introduction||m.description||'',type:Number(m.domainType)===0?'Film':'Series'})).filter(x=>x.id);
}
app.get('/api/loklok/home',async(req,res)=>{
  try{const page=Math.max(0,Math.min(10,Number(req.query.page||0)));const data=await loklokRequest(`/homePage/getHome?page=${page}`);res.json({items:loklokItems(data)});}
  catch(e){res.status(502).json({message:`Katalog Loklok tidak dapat dimuat: ${e.message}`});}
});
app.get('/api/loklok/search',async(req,res)=>{
  try{const q=String(req.query.q||'').trim();if(!q)return res.json({items:[]});
    const data=await loklokRequest('/search/v1/searchWithKeyWord',{method:'POST',body:JSON.stringify({searchKeyWord:q,size:30,sort:'',searchType:''})});
    const results=data?.data?.searchResults||data?.data?.items||[];
    res.json({items:results.map(m=>({provider:'loklok',id:m.id,category:m.category??m.domainType??0,title:m.title||m.name||'Untitled',poster:m.coverVerticalUrl||m.imageUrl||'',backdrop:m.coverHorizontalUrl||'',year:m.releaseTime||m.year||'',description:m.introduction||'',type:Number(m.domainType)===0?'Film':'Series'})).filter(x=>x.id)});
  }catch(e){res.status(502).json({message:`Pencarian Loklok gagal: ${e.message}`});}
});
app.get('/api/loklok/detail/:id',async(req,res)=>{
  try{const category=String(req.query.category??'0');const data=await loklokRequest(`/movieDrama/get?id=${encodeURIComponent(req.params.id)}&category=${encodeURIComponent(category)}`);const m=data?.data;
    if(!m)return res.status(404).json({message:'Detail judul tidak ditemukan.'});
    res.json({provider:'loklok',id:m.id,title:m.name||m.title||'Untitled',poster:m.coverVerticalUrl||'',backdrop:m.coverHorizontalUrl||'',description:m.introduction||'',year:m.year||m.releaseTime||'',score:m.score||'',type:category==='0'?'Film':'Series',genres:m.tagNameList||[],episodes:(m.episodeVo||[]).map(e=>({id:e.id,number:e.seriesNo,title:e.name||`Episode ${e.seriesNo}`,duration:e.duration||''}))});
  }catch(e){res.status(502).json({message:`Detail Loklok gagal: ${e.message}`});}
});


app.post('/register',async(req,res)=>{
  try{
    const {username,email,password}=req.body||{};
    if(!username||!email||!password) return res.status(400).json({message:'Username, email, dan password wajib diisi.'});
    if(password.length<6) return res.status(400).json({message:'Password minimal 6 karakter.'});
    const exists=await User.findOne({email:email.toLowerCase()});
    if(exists) return res.status(409).json({message:'Email sudah terdaftar.'});
    const u=await User.create({username,email:email.toLowerCase(),password:await bcrypt.hash(password,12)});
    res.json({token:sign(u),user:safeUser(u)});
  }catch(e){res.status(500).json({message:e.message});}
});
app.post('/login',async(req,res)=>{
  try{
    const {email,password}=req.body||{};
    const u=await User.findOne({email:String(email||'').toLowerCase()});
    if(!u||!await bcrypt.compare(password||'',u.password)) return res.status(401).json({message:'Email atau password salah.'});
    res.json({token:sign(u),user:safeUser(u)});
  }catch(e){res.status(500).json({message:e.message});}
});
app.get('/logout',auth,(req,res)=>res.json({message:'Berhasil logout.'}));
app.get('/profile',auth,(req,res)=>res.json({user:safeUser(req.user)}));
app.post('/forgotpassword',(req,res)=>res.status(501).json({message:'Reset password belum dikonfigurasi. Hubungi admin.'}));

app.get('/media',auth,async(req,res)=>res.json(await Media.find().sort({createdAt:-1}).then(a=>a.map(mediaOut))));
app.get('/media/search/:search',auth,async(req,res)=>{
  const q=req.params.search.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const items=await Media.find({$or:[{title:{$regex:q,$options:'i'}},{description:{$regex:q,$options:'i'}},{genre:{$regex:q,$options:'i'}}]});
  res.json(items.map(mediaOut));
});
app.get('/media/recommend/:userid',auth,async(req,res)=>{
  const watched=req.user.history.map(x=>x.media);
  res.json((await Media.find({_id:{$nin:watched}}).limit(24)).map(mediaOut));
});
app.get('/media/:mediaid',auth,async(req,res)=>{
  const m=await Media.findById(req.params.mediaid); if(!m)return res.status(404).json({message:'Media tidak ditemukan.'});
  res.json(mediaOut(m));
});
app.get('/media/watchlist/:userid',auth,async(req,res)=>{
  if(String(req.user._id)!==req.params.userid)return res.status(403).json({message:'Tidak diizinkan.'});
  await req.user.populate('watchlist');res.json(req.user.watchlist.map(mediaOut));
});
// Per README: GET removes an item, POST adds it.
app.get('/media/watchlist/:mediaid/:userid',auth,async(req,res)=>{
  if(String(req.user._id)!==req.params.userid)return res.status(403).json({message:'Tidak diizinkan.'});
  req.user.watchlist=req.user.watchlist.filter(x=>String(x)!==req.params.mediaid);await req.user.save();res.json({message:'Dihapus dari My List.'});
});
app.post('/media/watchlist/:mediaid/:userid',auth,async(req,res)=>{
  if(String(req.user._id)!==req.params.userid)return res.status(403).json({message:'Tidak diizinkan.'});
  const m=await Media.findById(req.params.mediaid);if(!m)return res.status(404).json({message:'Media tidak ditemukan.'});
  if(!req.user.watchlist.some(x=>String(x)===String(m._id)))req.user.watchlist.push(m._id);
  await req.user.save();res.json({message:'Ditambahkan ke My List.'});
});
app.get('/media/history/:userid',auth,async(req,res)=>{
  if(String(req.user._id)!==req.params.userid)return res.status(403).json({message:'Tidak diizinkan.'});
  await req.user.populate('history.media');res.json(req.user.history.filter(x=>x.media).map(x=>({watchedAt:x.watchedAt,media:mediaOut(x.media)})));
});
app.post('/media/history/:userid/:mediaid',auth,async(req,res)=>{
  if(String(req.user._id)!==req.params.userid)return res.status(403).json({message:'Tidak diizinkan.'});
  const m=await Media.findById(req.params.mediaid);if(!m)return res.status(404).json({message:'Media tidak ditemukan.'});
  req.user.history.unshift({media:m._id,watchedAt:new Date()});req.user.history=req.user.history.slice(0,100);await req.user.save();res.json({message:'Riwayat diperbarui.'});
});

// Streaming is free on this self-hosted server. Each media item must have an authorized source URL.
app.post('/media/stream/:mediaid/:userid',auth,async(req,res)=>{
  if(String(req.user._id)!==req.params.userid)return res.status(403).json({message:'Tidak diizinkan.'});
  const m=await Media.findById(req.params.mediaid);if(!m)return res.status(404).json({message:'Media tidak ditemukan.'});
  const sources=Object.fromEntries(m.sources||[]);
  const requested=String(req.body?.quality||'auto');
  const quality=requested==='auto'?(Object.keys(sources).sort((a,b)=>parseInt(b)-parseInt(a))[0]||Object.keys(sources)[0]):requested;
  const source=sources[quality];
  if(!source)return res.status(404).json({message:'Sumber video untuk kualitas ini belum tersedia.'});
  await User.updateOne({_id:req.user._id},{$push:{history:{$each:[{media:m._id,watchedAt:new Date()}],$position:0,$slice:100}}});
  const fileUrl=`/media/${m._id}/file?quality=${encodeURIComponent(quality)}&token=${encodeURIComponent(sign(req.user))}`;
  res.json({quality,url:fileUrl,playUrl:fileUrl,downloadUrl:`${fileUrl}&download=1`,availableQualities:Object.keys(sources)});
});
app.get('/media/:mediaid/file',auth,async(req,res)=>{
  const m=await Media.findById(req.params.mediaid);if(!m)return res.status(404).end('Not found');
  const sources=Object.fromEntries(m.sources||[]);const quality=String(req.query.quality||'');
  const source=sources[quality];if(!source)return res.status(404).end('Source not found');
  try{
    const headers={};if(req.headers.range)headers.Range=req.headers.range;
    const upstream=await fetch(source,{headers});
    if(!upstream.ok&&upstream.status!==206)return res.status(upstream.status).end('Source unavailable');
    res.status(upstream.status);
    for(const k of ['content-type','content-length','content-range','accept-ranges']){const v=upstream.headers.get(k);if(v)res.setHeader(k,v);}
    if(req.query.download==='1')res.setHeader('Content-Disposition',`attachment; filename="${m.title.replace(/[^a-z0-9-_]/gi,'_')}-${quality}.mp4"`);
    else res.setHeader('Content-Disposition','inline');
    if(upstream.body)await pipeline(Readable.fromWeb(upstream.body),res);
    else res.end();
  }catch(e){if(!res.headersSent)res.status(502).json({message:'Gagal mengambil sumber video.'});}
});

// Admin-only catalog management. Use URLs for media files you own or are licensed to distribute.
app.post('/admin/media',auth,admin,async(req,res)=>{
  const {title,sources,...rest}=req.body||{};
  if(!title||!sources||typeof sources!=='object'||!Object.keys(sources).length)return res.status(400).json({message:'title dan sources wajib diisi.'});
  const m=await Media.create({title,sources,...rest});res.status(201).json(mediaOut(m));
});
app.delete('/admin/media/:id',auth,admin,async(req,res)=>{
  await Media.findByIdAndDelete(req.params.id);res.json({message:'Media dihapus.'});
});

app.get('/health',(req,res)=>res.json({ok:true,app:'NEXFLIX Full Free'}));
app.get('*',(req,res)=>res.sendFile(path.join(ROOT,'public','index.html')));

const port=process.env.PORT||3000;
await mongoose.connect(process.env.MONGODB_URI||'mongodb://127.0.0.1:27017/nexflix');
if(process.env.ADMIN_EMAIL&&process.env.ADMIN_PASSWORD){
  const email=process.env.ADMIN_EMAIL.toLowerCase();
  let a=await User.findOne({email});
  if(!a)a=await User.create({username:'Administrator',email,password:await bcrypt.hash(process.env.ADMIN_PASSWORD,12),role:'admin'});
  else if(a.role!=='admin'){a.role='admin';await a.save();}
}
app.listen(port,()=>console.log(`NEXFLIX running at http://localhost:${port}`));
