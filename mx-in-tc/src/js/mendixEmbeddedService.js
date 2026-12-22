import PopupBlockedErrorPanel from 'viewmodel/PopupBlockedErrorPanelViewModel';
import GeneralErrorPanel from 'viewmodel/GeneralErrorPanelViewModel';
import { ensureHasValidSession } from './mendixEmbeddedAuthentication';
import { registerMendixLogout } from './mendixEmbeddedLogout';
import {
    getResolvedMendixConfiguration,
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

export const mountMendix = async( elementRefList, config, context, reloadAction, tcServerVersion ) => {
    const containerRef = elementRefList.get( 'mendixContainer' );
    let signal;

    try {
        const { url, parameters } = getResolvedMendixConfiguration( config, context );
        const loadKey = JSON.stringify( { url, parameters } );

        const current = loadByContainerRef.get( containerRef );
        const pending = { url, tcServerVersion, parameters };
        // Authentication and module loading don't depend on the selection. Render only the latest one.
        if ( current?.pending?.url === url && current.pending.tcServerVersion === tcServerVersion ) {
            current.pending = pending;
            current.loadKey = loadKey;
            return;
        }

        if ( current?.loadKey === loadKey && !current.pending ) {
            return;
        }

        mendixCleanupFunction( elementRefList );

        const controller = new AbortController();
        signal = controller.signal;

        const load = { loadKey, controller, pending };
        loadByContainerRef.set( containerRef, load );

        const appPromise = importEmbeddedApp( url );

        await ensureHasValidSession( url, tcServerVersion, signal );
        registerMendixLogout( url );

        if ( signal.aborted ) {
            return;
        }

        const app = await appPromise;
        if ( signal.aborted ) {
            return;
        }

        if ( !containerRef.current ) {
            throw new MendixEmbeddedError( 'CONTAINER_NOT_FOUND' );
        }

        const latest = load.pending;
        load.pending = undefined;
        await renderMendixApp( app, containerRef.current, url, latest.parameters, signal, () => {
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

const importEmbeddedApp = ( url ) => {
    const appPromise = import( /* webpackIgnore: true */ new URL( 'dist/embedded-index.js', url ).toString() );
    // Suppress unhandled rejection if sign-in fails or aborts before appPromise is awaited.
    appPromise.catch( () => undefined );
    return appPromise;
};

const renderMendixApp = async( app, container, url, parameters, signal, onReload ) => {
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

    unmount = await app.render( appContainer, { remoteUrl: url, minHeight: '100vh', parameters } );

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
