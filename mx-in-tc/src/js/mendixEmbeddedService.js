import PopupBlockedErrorPanel from 'viewmodel/PopupBlockedErrorPanelViewModel';
import GeneralErrorPanel from 'viewmodel/GeneralErrorPanelViewModel';
import { ensureHasValidSession } from './mendixEmbeddedAuthentication';
import { registerMendixLogout } from './mendixEmbeddedLogout';
import {
    getResolvedMendixConfiguration,
    getThemeRootClass,
    MendixEmbeddedError
} from './mendixEmbeddedUtils';

const RELOAD_EVENT = 'embedded-app-reload';

// A Map instead of a WeakMap so that every mounted application can be cleaned up on logout.
const loadByContainerRef = new Map();

// Keep AW's document handlers from resetting dropEffect when Mendix accepts a drop.
const stopHandledDrag = event => {
    if ( event.defaultPrevented ) {
        event.stopPropagation();
    }
};

export const mendixEmbeddedRenderFunction = ( { elementRefList, viewModel, actions } ) => {
    const { errorCode } = viewModel.data;

    return <>
        <div ref={elementRefList.get( 'mendixContainer' )} className='aw-base-scrollPanel'
            onDragEnter={stopHandledDrag} onDragOver={stopHandledDrag} onDrop={stopHandledDrag} />

        {errorCode === 'POPUP_BLOCKED' && <PopupBlockedErrorPanel retry={() => actions.loadMendix( { elementRefList } )} />}

        {errorCode && errorCode !== 'POPUP_BLOCKED' &&
            <GeneralErrorPanel errorCode={errorCode} reload={actions.reload} />}
    </>;
};

export const mountMendix = async( elementRefList, config, context, reloadAction, tcServerVersion, awTheme ) => {
    const containerRef = elementRefList.get( 'mendixContainer' );
    let signal;

    try {
        const { url, parameters, configurationKey } = getResolvedMendixConfiguration( config, context );
        const rootClass = getThemeRootClass( awTheme );
        const loadKey = JSON.stringify( { configurationKey, rootClass } );

        if ( loadByContainerRef.get( containerRef )?.loadKey === loadKey ) {
            return;
        }

        mendixCleanupFunction( elementRefList );

        const controller = new AbortController();
        signal = controller.signal;

        loadByContainerRef.set( containerRef, { loadKey, controller } );

        await ensureHasValidSession( url, tcServerVersion, signal );
        registerMendixLogout( url );

        if ( signal.aborted ) {
            return;
        }

        const embeddedAppUrl = new URL( 'dist/embedded-index.js', url ).toString();
        const app = await import( /* webpackIgnore: true */ embeddedAppUrl );
        if ( signal.aborted ) {
            return;
        }

        if ( !containerRef.current ) {
            throw new MendixEmbeddedError( 'CONTAINER_NOT_FOUND' );
        }

        await renderMendixApp( app, containerRef.current, url, parameters, rootClass, signal, () => {
            mendixCleanupFunction( elementRefList );
            reloadAction( { elementRefList } );
        } );

        if ( !signal.aborted ) {
            return { errorCode: null };
        }
    } catch ( error ) {
        if ( signal?.aborted ) {
            return;
        }

        mendixCleanupFunction( elementRefList );

        return {
            errorCode: error instanceof MendixEmbeddedError ? error.errorCode : 'UNEXPECTED_ERROR'
        };
    }
};

const renderMendixApp = async( app, container, url, parameters, rootClass, signal, onReload ) => {
    const appContainer = document.createElement( 'div' );
    // The Mendix app sizes itself to this element, so make it fill the container by setting h-12 (full height)
    appContainer.className = 'h-12';
    container.appendChild( appContainer );

    appContainer.addEventListener( RELOAD_EVENT, onReload, { once: true, signal } );

    let unmount;
    signal.addEventListener( 'abort', () => {
        try {
            unmount?.();
        } finally {
            appContainer.remove();
        }
    }, { once: true } );

    unmount = await app.render( appContainer, { remoteUrl: url, minHeight: '100vh', parameters, rootClass } );

    if ( signal.aborted ) {
        unmount?.();
    }
};

export const mendixCleanupFunction = ( elementRefList ) => {
    const containerRef = elementRefList.get( 'mendixContainer' );
    const load = loadByContainerRef.get( containerRef );

    loadByContainerRef.delete( containerRef );
    load?.controller.abort();
};

/**
 * Cleans up every mounted Mendix application, for example before logging out of Mendix.
 */
export const mendixCleanupAll = () => {
    const loads = Array.from( loadByContainerRef.values() );
    loadByContainerRef.clear();

    loads.forEach( load => load.controller.abort() );
};

export const reloadPage = () => window.location.reload();
