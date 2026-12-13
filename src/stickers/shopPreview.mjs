import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);

/** Generate a low-resolution animated GIF PREVIEW, not paid original assets.
 * All source downloads are private, bounded, and destroyed after conversion.
 */
function createPreview({fetchSource,native=false}={}){
 if(typeof fetchSource!=='function')throw Error('STICKER_SHOP_PREVIEW_SOURCE_MISSING');
 const cache=new Map(),pending=new Map();
 return async function preview({productId,index,item}={}){
  if(typeof productId!=='string'||!/^sp_[a-f0-9]{24}$/.test(productId)||
     !Number.isSafeInteger(index)||index<0||index>=200||
     typeof item?.file_id!=='string'||!/^[A-Za-z0-9_-]{3,256}$/.test(item.file_id))
   throw Error('STICKER_SHOP_PREVIEW_ITEM_INVALID');
  const key=productId+':'+index+':'+item.file_id;
  if(cache.has(key))return cache.get(key);
  if(pending.has(key))return pending.get(key);
  if(pending.size>=6)throw Error('STICKER_SHOP_PREVIEW_BUSY');
  const task=(async()=>{
   const dir=await mkdtemp(join(tmpdir(),'cv-sticker-shop-'));
   let dl;
   try{
    dl=await fetchSource(item.file_id,dir);
    if(typeof dl?.path!=='string')throw Error('STICKER_SHOP_PREVIEW_FETCH_FAILED');
    let type='animation';
    if(native){
     const probe=await run('ffprobe',['-v','error','-select_streams','v:0','-count_frames',
      '-show_entries','stream=nb_read_frames,codec_name','-of','json',dl.path],
      {timeout:15000,maxBuffer:16384});
     const stream=JSON.parse(probe.stdout).streams?.[0];
     if(!stream)throw Error('STICKER_PREVIEW_NO_VIDEO_STREAM');
     const frames=Number(stream.nb_read_frames);
     if(!Number.isSafeInteger(frames)||frames<1)throw Error('STICKER_PREVIEW_FRAME_COUNT_UNKNOWN');
     type=frames===1?'photo':'animation';
    }
    const file=join(dir,type==='photo'?'preview.png':'preview.gif');
    // Native buyer preview is not a sticker file; reduce dimensions without
    // enlargement or cropping. The existing owner/shop GIF remains unchanged.
    const scale="scale=w='min(256,iw)':h='min(256,ih)':force_original_aspect_ratio=decrease";
    const args=native
      ? type==='photo'?['-frames:v','1','-vf',scale,'-threads','1']
        :['-t','3','-vf','fps=8,'+scale,'-loop','0']
      :['-t','3','-vf','fps=8,scale=128:128:force_original_aspect_ratio=decrease,pad=128:128:(ow-iw)/2:(oh-ih)/2:color=white@0','-loop','0'];
    await run('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-y',
      '-i',dl.path,...args,file],{timeout:25000,maxBuffer:16384});
    const info=await stat(file);
    if(!info.isFile()||info.size<1||info.size>1_500_000)
      throw Error('STICKER_SHOP_PREVIEW_BOUNDARY');
    const bytes=await readFile(file);
    if(cache.size>=64)cache.delete(cache.keys().next().value);
    const result=native?{type,bytes}:bytes;
    cache.set(key,result);
    return result;
   }finally{
    await dl?.cleanup?.().catch(()=>{});
    await rm(dir,{recursive:true,force:true});
   }
  })();
  pending.set(key,task);
  try{return await task;}finally{pending.delete(key);}
 };
}

export function createStickerShopPreview(options={}){return createPreview(options);}
export function createStickerSalePreview(options={}){return createPreview({...options,native:true});}
