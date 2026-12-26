import { programKeywords } from './task-keywords.js';

const $ = id => document.getElementById(id);
const chapters = ['start','modes','results','faq','logs'];

export function guideSection(hash) {
  if (hash === '#guide') return 'start';
  return chapters.find(key => hash === '#guide/' + key);
}

export function openGuide(section = 'start') {
  const current = chapters.includes(section) ? section : 'start';
  window.history.replaceState(null, '', current === 'start' ? '#guide' : '#guide/' + current);
  for (const item of document.querySelectorAll('.guide-menu [data-guide]')) {
    const selected = item.dataset.guide === current;
    item.setAttribute('aria-pressed', String(selected));
    $(item.getAttribute('aria-controls')).hidden = !selected;
  }
}

export function wireGuide({ navigate, listen, split }) {
  for (const table of document.querySelectorAll('#guide-results table')) {
    const labels = table.tHead.rows[0].cells;
    for (const row of table.tBodies[0].rows) {
      for (const cell of row.querySelectorAll('td')) cell.dataset.label = labels[cell.cellIndex].textContent;
    }
  }
  for (const button of document.querySelectorAll('[data-guide]')) {
    listen(button,'click',() => navigate('guide',button.dataset.guide));
  }
  listen(window,'hashchange',() => {
    const section = guideSection(location.hash);
    if (section) return navigate('guide',section);
  });
  function updateExample() {
    const words = split($('guideQuery').value);
    const { directions,jobTypes } = programKeywords(words);
    $('guideOriginal').textContent = words.join('，') || '等待输入';
    $('guideDirection').textContent = directions.join('，') || '请补充岗位名';
    $('guideType').textContent = jobTypes.join('，') || '不限';
  }
  for (const button of document.querySelectorAll('#guide [data-example]')) {
    listen(button,'click',() => {
      $('guideQuery').value = button.dataset.example;
      updateExample();
    });
  }
  listen($('guideQuery'),'input',updateExample);
  updateExample();
}
