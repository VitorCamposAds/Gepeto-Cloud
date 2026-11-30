(function () {
  'use strict';

  const previousNames = /\bALADO(?: Web)?\b/gi;
  const productName = 'Oficina do Gepeto';

  function rename(value) {
    return String(value ?? '').replace(previousNames, productName);
  }

  function renameTextNodes(root) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest('script, style')) continue;
      const updated = rename(node.nodeValue);
      if (updated !== node.nodeValue) node.nodeValue = updated;
    }
  }

  function renameAttributes(root) {
    if (!(root instanceof Element)) return;
    [root, ...root.querySelectorAll('[title], [aria-label], [placeholder]')].forEach(element => {
      ['title', 'aria-label', 'placeholder'].forEach(attribute => {
        if (!element.hasAttribute(attribute)) return;
        const current = element.getAttribute(attribute);
        const updated = rename(current);
        if (updated !== current) element.setAttribute(attribute, updated);
      });
    });
  }

  document.title = rename(document.title);
  renameTextNodes(document.body);
  renameAttributes(document.body);

  const observer = new MutationObserver(mutations => {
    mutations.forEach(mutation => {
      if (mutation.type === 'characterData') {
        const updated = rename(mutation.target.nodeValue);
        if (updated !== mutation.target.nodeValue) mutation.target.nodeValue = updated;
        return;
      }
      mutation.addedNodes.forEach(node => {
        if (node.nodeType === Node.TEXT_NODE) {
          const updated = rename(node.nodeValue);
          if (updated !== node.nodeValue) node.nodeValue = updated;
          return;
        }
        if (node.nodeType === Node.ELEMENT_NODE) {
          renameTextNodes(node);
          renameAttributes(node);
        }
      });
    });
  });

  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  window.OFICINA_DO_GEPETO = Object.freeze({ name: productName, previousName: 'ALADO' });
})();
