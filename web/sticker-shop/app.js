(() => {
 'use strict';
 const app=window.Telegram?.WebApp;
 const $=id=>document.getElementById(id);
 const pid=new URLSearchParams(location.search).get('product');
 const initData=app?.initData;
 let loading=false;
 const notice=(value,error=false)=>{$('notice').textContent=value;$('notice').className=error?'error':'';};
 function invalid(){notice('CreateVdobotの「パックを見る」から開いてください。',true);}
 async function request(path,extra={}){
  const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},
   credentials:'same-origin',cache:'no-store',
   body:JSON.stringify({initData,productId:pid,...extra})});
  const json=await r.json();
  if(!r.ok)throw Error(json.error||'request_failed');
  return json;
 }
 async function ownerGallery(){
  const packName=new URLSearchParams(location.search).get('pack');
  if(!/^[A-Za-z][A-Za-z0-9_]{1,63}$/.test(packName??'')||
     typeof initData!=='string'||!initData){invalid();return;}
  $('title').textContent='パックを読み込み中…';
  const requestOwner=async(path,extra={})=>{
    const res=await fetch(path,{method:'POST',
      headers:{'content-type':'application/json'},credentials:'same-origin',cache:'no-store',
      body:JSON.stringify({initData,packName,...extra})});
    const result=await res.json();
    if(!res.ok)throw Error(result.error||'gallery_failed');
    return result;
  };
  let page=0;
  const grid=$('grid');
  const controls=document.createElement('nav');
  controls.className='gallery-navigation';
  controls.setAttribute('aria-label','画像一覧ページ送り');
  grid.insertAdjacentElement('afterend',controls);
  async function display(requestedPage){
    loading=true;
    grid.textContent='';controls.textContent='';
    notice('画像を読み込んでいます…');
    try{
      const list=await requestOwner('/api/my-pack/catalog',{page:requestedPage});
      page=requestedPage;
      $('title').textContent=list.title;
      $('summary').textContent=(list.kind==='custom_emoji'?'絵文字':'ステッカー')+
        ' · '+list.page+'ページ · '+list.items.length+'個';
      if(!list.items.length){notice('このページには素材がありません。',true);return;}
      notice('編集する画像をタップしてください。');
      for(const item of list.items){
        const tile=document.createElement('button');
        tile.type='button';tile.className='gallery-tile';
        tile.setAttribute('aria-label','素材 '+(page*10+item.index+1)+'を編集');
        const img=document.createElement('img');
        img.src=item.preview;img.alt='素材 '+(page*10+item.index+1);
        img.loading='lazy';
        img.addEventListener('error',()=>{
          tile.disabled=true;tile.textContent='画像を取得できません';
        });
        tile.appendChild(img);
        tile.addEventListener('click',async()=>{
          if(loading)return;
          loading=true;
          [...grid.querySelectorAll('button')].forEach(b=>{b.disabled=true;});
          notice('選んだ素材をBotの編集画面で開いています…');
          try{
            await requestOwner('/api/my-pack/select',{page,index:item.index});
            notice('BotのDMに編集メニューを表示しました。');
            app?.close?.();
          }catch{
            notice('選択を確認できません。BotのDMから開き直してください。',true);
            [...grid.querySelectorAll('button')].forEach(b=>{b.disabled=false;});
          }finally{loading=false;}
        });
        grid.appendChild(tile);
      }
      const addButton=(text,onClick)=>{
        const control=document.createElement('button');
        control.type='button';control.textContent=text;
        control.addEventListener('click',()=>{if(!loading)onClick();});
        controls.appendChild(control);
      };
      addButton('🔙 戻る',()=>page>0?display(page-1):app?.close?.());
      addButton('キャンセル',()=>app?.close?.());
      if(list.hasNext)addButton('次 ➔',()=>display(page+1));
    }catch{notice('パックの画像を表示できません。BotのDMから開き直してください。',true);}
    finally{loading=false;}
  }
  await display(0);
 }
 async function main(){
  app?.ready?.();app?.expand?.();
  if(location.pathname==='/shop/my-pack'){await ownerGallery();return;}
  if(!/^sp_[a-f0-9]{24}$/.test(pid??'')||typeof initData!=='string'||!initData){
   invalid();return;
  }
  try{
   const result=await request('/api/catalog',{nativeEntry:true});
   if(typeof result.botUrl!=='string'||
      !/^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{4,31}\?start=buy_sp_[a-f0-9]{24}$/.test(result.botUrl))
     throw Error('native_entry_invalid');
   $('title').textContent='CreateVdobot';
   notice('パックのプレビューと購入はBotのDMで利用できます。');
   $('payment').hidden=false;
   const button=$('buy');
   button.disabled=false;
   button.addEventListener('click',()=>{
    if(typeof app?.openTelegramLink==='function')app.openTelegramLink(result.botUrl);
    else location.href=result.botUrl;
   });
  }catch{notice('一覧を読み込めませんでした。CreateVdobotから開き直してください。',true);}
 }
 main();
})();