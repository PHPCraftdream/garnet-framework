import {goTo} from '@common/Dom/Nav/GoTo';

let activeLink: HTMLElement | null = null;

/** Navigates to a link through the same-page hot navigation flow. */
export const hotClickHandler = (event: MouseEvent, element: HTMLElement): void => {
    const href = element.getAttribute('href');
    if (activeLink && activeLink !== element) delete activeLink.dataset.hotClicked;
    activeLink = element;
    element.dataset.hotClicked = 'true';
    document.body.dataset.pageLeaving = 'true';

    if (!href) return;
    event.preventDefault();
    event.stopPropagation();
    goTo(href).catch(() => {
        delete element.dataset.hotClicked;
        delete document.body.dataset.pageLeaving;
        if (activeLink === element) activeLink = null;
    });
};
