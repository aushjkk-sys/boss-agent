const $ = id => document.getElementById(id);
const info = image => (image.type === 'image/png' ? 'PNG' : 'JPEG') + ' · ' + image.width + ' × ' +
  image.height + ' · ' + Math.max(1,Math.round(image.size / 1024)) + ' KB';
const source = image => 'data:' + image.type + ';base64,' + image.base64;

// The server only accepts locally decoded, re-encoded images. No path, file name,
// EXIF, raw file reference or actual image is stored in an application plan.
async function decode(file) {
  if (!['image/jpeg','image/png'].includes(file?.type) || file.size > 5 * 1024 * 1024) {
    throw new Error('请选择 5 MB 以内的 PNG 或 JPEG 图片');
  }
  const bitmap = await createImageBitmap(file).catch(()=>null);
  if (!bitmap) throw new Error('无法读取这张图片，请检查文件');
  const {width,height} = bitmap;
  try {
    if (width * height > 24000000 || Math.max(width,height) > 16000) throw new Error('图片过大，请选用 2400 万像素以内的图片');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(bitmap,0,0);
    const base64 = canvas.toDataURL(file.type,0.94).split(',')[1];
    const size = atob(base64).length;
    if (size > 5 * 1024 * 1024) throw new Error('处理后的图片超过 5 MB，请压缩后再试');
    return {type:file.type,width,height,size,base64};
  } finally { bitmap.close(); }
}

export async function chosenImage(api, enabled, expected) {
  if (!enabled) return null;
  const { image } = await api('resume/image',{includeData:true});
  if (!image) throw new Error('请先到「我的简历」保存图片简历，或取消本次发送图片');
  if (expected && image.id !== expected) throw new Error('图片简历已更换，请重新核对');
  return image;
}

export function imageReview(image, description) {
  if (!image) return '';
  return '<details class="picture-review"><summary><img alt="" src="' + source(image) +
    '"><span><strong>本次会发送图片简历</strong>' + description + '<small>' + info(image) +
    ' · 点击核对大图</small></span></summary><img alt="本次发送的图片简历" src="' + source(image) + '"></details>';
}

export function createImagePanel({ api, click, listen, modal, closeDialog, toast }) {
  let saved, latest = 0;
  function render(image) {
    saved = image;
    $('pictureSaved').hidden = !image;
    $('pickPicture').querySelector('span').textContent = image ? '更换图片' : '选择图片';
    if (image) {
      $('pictureInfo').textContent = info(image);
      $('pictureThumb').src = source(image);
    } else $('pictureThumb').removeAttribute('src');
  }
  async function open() {
    const stamp = ++latest;
    const { image } = await api('resume/image',{includeData:true});
    if (stamp === latest) render(image);
  }
  click('pickPicture',()=> $('pictureFile').click());
  click('showPicture',()=> {
    if (saved) modal('本机图片简历','<img class="picture-full" alt="图片简历" src="'+source(saved)+'">');
  });
  function confirm(image) {
    const previous = saved?.id || '';
    modal(image ? '核对图片简历' : '删除本机图片简历',
      (image ? '<p>' + info(image) + '。保存到本机后，仍需在每次投递或跟进时单独选择发送。</p>' +
        '<img class="picture-full" alt="待保存的图片简历" src="' + source(image) + '">' :
        '<p>删除后，使用此图片的任务将无法继续发送。已发给招聘者的图片无法撤回。</p>'),
      '<button class="btn" id="cancelPicture">取消</button><button class="btn primary" id="confirmPicture">' +
      (image ? previous ? '确认替换' : '保存图片' : '确认删除') + '</button>');
    click('cancelPicture',closeDialog);
    click('confirmPicture',async () => {
      const button = $('confirmPicture');
      button.disabled = true;
      try {
        const result = image ? await api('resume/image/save',{previous,base64:image.base64}) :
          await api('resume/image/remove',{id:previous});
        latest++;
        render(image ? {...result.image,base64:image.base64} : null);
        if (button.isConnected && $('dialog').open) closeDialog();
        toast(image ? '图片简历已保存到本机' : '已删除本机图片简历');
      } finally { button.disabled = false; }
    });
  }
  listen($('pictureFile'),'change',async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const image = await decode(file);
    if (!$('resume').hidden) confirm(image);
  });
  click('removePicture',()=>confirm(null));
  return { open };
}
