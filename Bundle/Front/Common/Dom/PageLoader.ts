import {PageEvents} from '@common/Utils/Ui/PageEvents';
import {ECommonEvents} from '@common/Support/Enums';

import PAGE_LOADER_DEFAULT_TIMEOUT from '@common/Dom/PageLoader/PageLoaderDefaults';

const scheduleReloaded = (resolve: () => void): void => {
    requestAnimationFrame(() => {
        PageEvents.init().emmit(ECommonEvents.PAGE_RELOADED, null);
        resolve();
    });
};

const emitReloaded = (): Promise<void> => new Promise<void>(scheduleReloaded);

/** Loads scripts, styles, and server-rendered pages into the current document. */
export const PageLoader = {
    /** Default timeout for loading page resources. */
    DEFAULT_TIMEOUT: PAGE_LOADER_DEFAULT_TIMEOUT,


    /** Loads scripts not already present in the document. */
    loadScripts(resources: readonly string[], timeout: number = PageLoader.DEFAULT_TIMEOUT): Promise<string[]> {
        if (!resources?.length) {
            return Promise.resolve([]);
        }

        const promises: Promise<string>[] = [];

        for (const resource of resources) {
            const scripts = document.scripts;
            let loaded = false;

            for (let i = 0; i < scripts.length; i++) {
                const loadedSrc: string = scripts[i].src;

                if (loadedSrc.includes(resource)) {
                    loaded = true;
                    break;
                }
            }

            if (loaded) {
                continue;
            }

            const promise = new Promise<string>((resolve, reject) => {
                const script = document.createElement('script');
                script.src = resource;

                const timeoutId = setTimeout(() => {
                    script.remove();
                    reject(new Error(`Timeout loading script: ${resource}`));
                }, timeout);

                script.addEventListener('load', () => {
                    clearTimeout(timeoutId);
                    resolve(resource);
                }, {once: true});
                script.addEventListener('error', () => {
                    clearTimeout(timeoutId);
                    reject(new Error(`Failed to load script: ${resource}`));
                }, {once: true});
                document.head.appendChild(script);
            });

            promises.push(promise);
        }

        return Promise.all(promises);
    },

    /** Loads stylesheets not already present in the document. */
    loadStyles(resources: readonly string[], timeout: number = PageLoader.DEFAULT_TIMEOUT): Promise<string[]> {
        const promises: Promise<string>[] = [];

        if (!resources?.length) {
            return Promise.resolve([]);
        }

        const linkElements = Array.from(document.querySelectorAll('link[rel="stylesheet"][href]')) as HTMLElement[];
        const styles: string[] = [];

        for (let linkElement of linkElements) {
            styles.push(linkElement.getAttribute('href'));
        }

        for (const resource of resources) {
            let loaded = false;

            for (const loadedHref of styles) {
                if (loadedHref && loadedHref.includes(resource)) {
                    loaded = true;
                    break;
                }
            }

            if (loaded) {
                continue;
            }

            const promise = new Promise<string>((resolve, reject) => {
                const link = document.createElement('link');
                link.rel = 'stylesheet';
                link.href = resource;

                const timeoutId = setTimeout(() => {
                    link.remove();
                    reject(new Error(`Timeout loading style: ${resource}`));
                }, timeout);

                link.addEventListener('load', () => {
                    clearTimeout(timeoutId);
                    resolve(resource);
                }, {once: true});
                link.addEventListener('error', () => {
                    clearTimeout(timeoutId);
                    reject(new Error(`Failed to load style: ${resource}`));
                }, {once: true});
                document.head.appendChild(link);
            });

            promises.push(promise);
        }

        return Promise.all(promises);
    },

    /** Replaces the current page with parsed server-rendered HTML. */
    updatePage(html: string): Promise<void> {
        // Single DOMParser pass: regex-extraction of <body>...</body> was
        // brittle (responses with multiline data-* attrs, escaped quotes, or
        // inline JSON containing `</script>` could yield an empty/truncated
        // body — that was the magic-link white-screen bug).
        const parser = new DOMParser();
        const doc = parser.parseFromString(html, 'text/html');

        // ---- head: title + meta merge ------------------------------------
        const newTitle = doc.querySelector('title');
        if (newTitle) {
            document.title = newTitle.textContent ?? '';
        }

        const newMetas = Array.from(doc.head.querySelectorAll('meta[name]'));
        for (const meta of newMetas) {
            const name = meta.getAttribute('name');
            if (!name) {
                continue;
            }
            const existing = document.head.querySelector(`meta[name="${name}"]`) as HTMLMetaElement | null;
            if (existing) {
                existing.content = (meta as HTMLMetaElement).content;
            } else {
                document.head.appendChild(meta.cloneNode(true));
            }
        }

        // ---- collect external resources to load --------------------------
        const stylesToLoad: string[] = [];
        for (const link of Array.from(doc.querySelectorAll('link[rel="stylesheet"][href]'))) {
            const href = link.getAttribute('href');
            if (href) {
                stylesToLoad.push(href);
            }
        }

        const scriptsToLoad: string[] = [];
        for (const scriptEl of Array.from(doc.querySelectorAll('script[src]'))) {
            const src = scriptEl.getAttribute('src');
            if (src) {
                scriptsToLoad.push(src);
            }
        }

        // ---- head: inline <style id="..."> / <script id="..."> merge -----
        for (const style of Array.from(doc.querySelectorAll('style[id]'))) {
            if (!document.getElementById(style.id)) {
                document.head.appendChild(style.cloneNode(true));
            }
        }
        // __GARNET_* inline scripts carry per-request state (CSRF token,
        // account id, user payload) that must track the LATEST server
        // response, not the first page load. Two cases to handle:
        //   1. content changed (e.g. CSRF after Session::rotate()) — the
        //      existing <script> must be REPLACED: assigning textContent on
        //      an already-inserted element does NOT re-execute it, so
        //      window.__GARNET_CSRF__ would stay stale until a hard reload
        //      and the next POST would 403.
        //   2. the server no longer emits it (e.g. __GARNET_USER__ after
        //      logout — HtmlLayout omits it once account_id is 0) — the
        //      stale element and its global must be dropped, or the previous
        //      user's data lingers in JS until a hard reload.
        // Non-__GARNET_ inline <script id> tags keep skip-if-present
        // semantics to avoid blindly re-running arbitrary third-party init.
        const incomingStateIds = new Set<string>();

        for (const scriptEl of Array.from(doc.querySelectorAll('script[id]:not([src])'))) {
            const isStateScript = scriptEl.id.startsWith('__GARNET_');

            if (isStateScript) {
                incomingStateIds.add(scriptEl.id);
            }

            const existing = document.getElementById(scriptEl.id);
            const stale = isStateScript && !!existing
                && existing.textContent !== scriptEl.textContent;

            if (existing && !stale) {
                continue;
            }

            existing?.remove();

            // Re-create via createElement so the browser executes it —
            // a cloned/innerHTML-inserted <script> stays inert.
            const fresh = document.createElement('script');
            for (const attr of Array.from(scriptEl.attributes)) {
                fresh.setAttribute(attr.name, attr.value);
            }
            fresh.textContent = scriptEl.textContent;
            document.head.appendChild(fresh);
        }

        // Case 2: remove __GARNET_* state scripts the server stopped emitting
        // and clear their globals. By convention each script id equals its
        // own window global name (see HtmlLayout.en/ru.twig).
        // Skip this sweep entirely when the incoming response carries NO state scripts at all
        // (self-contained error/maintenance pages). If ANY state scripts are present (even just
        // __GARNET_CSRF__/__GARNET_PREFIX__), the sweep runs to handle legitimate partial removal
        // (e.g. __GARNET_USER__/__GARNET_ACCOUNT_ID__ after logout).
        if (incomingStateIds.size > 0) {
            for (const el of Array.from(document.querySelectorAll('script[id]'))) {
                if (!el.id.startsWith('__GARNET_') || incomingStateIds.has(el.id)) {
                    continue;
                }
                el.remove();
                (window as unknown as Record<string, unknown>)[el.id] = undefined;
            }
        }

        return PageLoader.loadStyles(stylesToLoad)
            .then(() => PageLoader.swapBody(doc, scriptsToLoad));
    },

    /**
     * Build the new body content into a detached fragment. Inline scripts are
     * recreated so the browser executes them.
     *
     * Script resources are loaded separately before this fragment is mounted.
     */
    buildBodyFragment(doc: Document): DocumentFragment {
        const frag = document.createDocumentFragment();

        for (const node of Array.from(doc.body.childNodes)) {
            if (node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === 'SCRIPT') {
                continue;
            }
            frag.appendChild(document.importNode(node, true));
        }

        for (const oldScript of Array.from(doc.body.querySelectorAll('script:not([src])'))) {
            const fresh = document.createElement('script');
            for (const attr of Array.from(oldScript.attributes)) {
                fresh.setAttribute(attr.name, attr.value);
            }
            fresh.textContent = oldScript.textContent;
            frag.appendChild(fresh);
        }

        return frag;
    },

    /** Swaps the page body with a cross-fade while preserving persistent UI.
     *
     * The incoming content gets time to render and hydrate before replacing the
     * outgoing content; reduced motion and failures use direct replacement.
     */
    swapBody(doc: Document, scriptsToLoad: readonly string[]): Promise<void> {
        const body = document.body;

        // The toast root is created once at boot (Framework.ts) and is NOT part
        // of any page's server HTML — keep it across the swap so toasts (incl.
        // navigation-error toasts) keep working after a hot navigation.
        const persistent = document.getElementById('global-toast');
        const keep = (n: ChildNode): boolean => n === persistent;

        // Plain replacement (reduced-motion / fallback path).
        const directSwap = (): Promise<void> => {
            for (const n of Array.from(body.childNodes)) {
                if (!keep(n)) {
                    body.removeChild(n);
                }
            }
            body.appendChild(PageLoader.buildBodyFragment(doc));
            // Clear the click-time "leaving" dim so the new content isn't faded.
            delete body.dataset.pageLeaving;
            delete body.dataset.pageSwapping;
            return PageLoader.loadScripts(scriptsToLoad).then(emitReloaded);
        };

        const prefersReduce = typeof window !== 'undefined'
            && typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        if (prefersReduce) {
            return directSwap();
        }

        try {
            // The old content to drop after the fade — everything except the
            // persistent toast root (kept so toasts survive the navigation).
            const outgoing = Array.from(body.childNodes).filter((n) => !keep(n));

            // Incoming layer: stacked over the old content, invisible until it
            // has rendered + hydrated.
            const incoming = document.createElement('div');
            incoming.className = 'page-swap-incoming';
            incoming.dataset.pageIncoming = 'true';
            incoming.appendChild(PageLoader.buildBodyFragment(doc));

            body.dataset.pageSwapping = 'true';
            body.appendChild(incoming);

            return PageLoader.loadScripts(scriptsToLoad)
                .then(emitReloaded)
                .then(() => new Promise<void>((resolve) => {
                    let done = false;
                    const finalize = () => {
                        if (done) return;
                        done = true;
                        incoming.removeEventListener('transitionend', onEnd);
                        // Drop the old content, promote the new one into normal flow.
                        for (const n of outgoing) {
                            if (n.parentNode === body) {
                                body.removeChild(n);
                            }
                        }
                        while (incoming.firstChild) {
                            body.insertBefore(incoming.firstChild, incoming);
                        }
                        if (incoming.parentNode === body) {
                            body.removeChild(incoming);
                        }
                        delete body.dataset.pageSwapping;
                        delete body.dataset.pageLeaving;
                        try { window.scrollTo(0, 0); } catch { /* noop */ }
                        resolve();
                    };
                    const onEnd = (e: TransitionEvent) => {
                        if (e.target === incoming && e.propertyName === 'opacity') {
                            finalize();
                        }
                    };

                    // Two frames: let the new islands mount before we reveal.
                    requestAnimationFrame(() => requestAnimationFrame(() => {
                        incoming.addEventListener('transitionend', onEnd);
                        incoming.dataset.in = 'true';
                        // Safety net if transitionend never fires.
                        setTimeout(finalize, 600);
                    }));
                }));
        } catch {
            return directSwap();
        }
    },
};
