import { render, waitFor } from '@testing-library/react';
import { ensureHasValidSession } from '../src/js/mendixEmbeddedAuthentication';
import { getResolvedMendixConfiguration, MendixEmbeddedError } from '../src/js/mendixEmbeddedUtils';
import { registerMendixLogout } from '../src/js/mendixEmbeddedLogout';
import {
    mendixCleanupAll,
    mendixCleanupFunction,
    mendixEmbeddedRenderFunction,
    mountMendix
} from '../src/js/mendixEmbeddedService';
import { render as renderApp } from 'https://apps.example.com/dist/embedded-index.js';

jest.mock( '../src/js/mendixEmbeddedAuthentication', () => ( {
    ensureHasValidSession: jest.fn()
} ) );

jest.mock( '../src/js/mendixEmbeddedLogout', () => ( {
    registerMendixLogout: jest.fn()
} ) );

jest.mock( '../src/js/mendixEmbeddedUtils', () => ( {
    ...jest.requireActual( '../src/js/mendixEmbeddedUtils' ),
    getResolvedMendixConfiguration: jest.fn()
} ) );

jest.mock( 'https://apps.example.com/dist/embedded-index.js', () => ( {
    render: jest.fn()
} ), { virtual: true } );

describe( 'mendixEmbeddedService', () => {
    const refs = containerRef => new Map( [ [ 'mendixContainer', containerRef ] ] );

    beforeEach( () => {
        jest.clearAllMocks();
    } );

    afterEach( () => {
        jest.restoreAllMocks();
    } );

    it( 'maps known configuration errors to component error state', async() => {
        getResolvedMendixConfiguration.mockImplementation( () => {
            throw new MendixEmbeddedError( 'MISSING_CONFIGURATION' );
        } );

        const result = await mountMendix(
            refs( { current: document.createElement( 'div' ) } ),
            null,
            {},
            jest.fn()
        );

        expect( result ).toEqual( { errorCode: 'MISSING_CONFIGURATION' } );
    } );

    it( 'maps session failures after resolving the configuration', async() => {
        getResolvedMendixConfiguration.mockReturnValue( {
            url: 'https://apps.example.com/',
            parameters: { uid: 'UID-123' }
        } );
        ensureHasValidSession.mockRejectedValue( new MendixEmbeddedError( 'LOGIN_FAILED' ) );

        const result = await mountMendix(
            refs( { current: document.createElement( 'div' ) } ),
            'https://apps.example.com/?uid={uid}',
            { uid: 'UID-123' },
            jest.fn(),
            'P2612.2026082800'
        );

        expect( getResolvedMendixConfiguration ).toHaveBeenCalledWith(
            'https://apps.example.com/?uid={uid}', { uid: 'UID-123' }
        );
        expect( ensureHasValidSession ).toHaveBeenCalledWith(
            'https://apps.example.com/', 'P2612.2026082800', expect.any( AbortSignal )
        );
        expect( result ).toEqual( { errorCode: 'LOGIN_FAILED' } );
        expect( registerMendixLogout ).not.toHaveBeenCalled();
    } );

    it( 'uses the unexpected error code for unrecognized failures', async() => {
        getResolvedMendixConfiguration.mockImplementation( () => {
            throw new Error( 'failure' );
        } );

        const result = await mountMendix(
            refs( { current: document.createElement( 'div' ) } ),
            null,
            {},
            jest.fn()
        );

        expect( result ).toEqual( { errorCode: 'UNEXPECTED_ERROR' } );
    } );

    it( 'allows cleanup before any application has mounted', () => {
        expect( () => mendixCleanupFunction( refs( {} ) ) ).not.toThrow();
    } );

    describe( 'application lifecycle', () => {
        let containerRef;
        let reload;
        let onUnmountError;
        const mount = () => mountMendix( refs( containerRef ), null, {}, reload );

        beforeEach( () => {
            containerRef = { current: document.createElement( 'div' ) };
            reload = jest.fn();
            getResolvedMendixConfiguration.mockReturnValue( {
                url: 'https://apps.example.com/', parameters: { uid: 'A' }
            } );
            ensureHasValidSession.mockResolvedValue();
            renderApp.mockReset();
            onUnmountError = undefined;
        } );

        afterEach( () => {
            mendixCleanupFunction( refs( containerRef ) );
            if ( onUnmountError ) {
                window.removeEventListener( 'error', onUnmountError );
            }
        } );

        it.each( [ 'dragenter', 'dragover', 'drop' ] )( 'lets only unhandled %s events reach AW', async type => {
            const parent = document.createElement( 'div' );
            render( mendixEmbeddedRenderFunction( {
                elementRefList: refs( containerRef ), viewModel: { data: {} }
            } ), { container: parent.appendChild( document.createElement( 'div' ) ) } );
            const awHandler = jest.fn();
            parent.addEventListener( type, awHandler );
            await mount();
            const appContainer = renderApp.mock.calls[0][0];
            const dispatch = () => appContainer.dispatchEvent( new Event( type, { bubbles: true, cancelable: true } ) );

            appContainer.addEventListener( type, event => event.preventDefault(), { once: true } );
            dispatch();
            expect( awHandler ).not.toHaveBeenCalled();
            dispatch();
            expect( awHandler ).toHaveBeenCalledTimes( 1 );
        } );

        it( 'deduplicates unchanged configuration and cleans up a mounted app', async() => {
            const unmount = jest.fn();
            renderApp.mockReturnValue( unmount );
            await mount();
            await mount();
            expect( renderApp ).toHaveBeenCalledTimes( 1 );
            expect( ensureHasValidSession ).toHaveBeenCalledTimes( 1 );
            expect( registerMendixLogout ).toHaveBeenCalledWith( 'https://apps.example.com/' );
            mendixCleanupFunction( refs( containerRef ) );
            mendixCleanupFunction( refs( containerRef ) );
            expect( unmount ).toHaveBeenCalledTimes( 1 );
        } );

        it( 'cleans up every mounted app at once', async() => {
            const unmount = jest.fn();
            renderApp.mockReturnValue( unmount );
            const otherContainerRef = { current: document.createElement( 'div' ) };
            await mount();
            await mountMendix( refs( otherContainerRef ), null, {}, reload );
            expect( renderApp ).toHaveBeenCalledTimes( 2 );

            mendixCleanupAll();
            mendixCleanupAll();

            expect( unmount ).toHaveBeenCalledTimes( 2 );
            expect( containerRef.current.childElementCount ).toBe( 0 );
            expect( otherContainerRef.current.childElementCount ).toBe( 0 );
        } );

        it( 'loads the client during sign-in but waits for a valid session to render', async() => {
            const loadClient = jest.fn( () => ( { render: renderApp } ) );
            jest.doMock( 'https://apps.example.com/cold/dist/embedded-index.js', loadClient, { virtual: true } );
            getResolvedMendixConfiguration.mockReturnValue( { url: 'https://apps.example.com/cold/', parameters: {} } );
            let finishSession;
            ensureHasValidSession.mockImplementationOnce( () => new Promise( resolve => { finishSession = resolve; } ) );

            const pending = mount();
            await waitFor( () => expect( loadClient ).toHaveBeenCalledTimes( 1 ) );
            expect( registerMendixLogout ).not.toHaveBeenCalled();
            expect( renderApp ).not.toHaveBeenCalled();

            finishSession();
            expect( await pending ).toEqual( { errorCode: null } );
            expect( renderApp ).toHaveBeenCalledTimes( 1 );
        } );

        it.each( [ 'POPUP_BLOCKED', 'UNEXPECTED_ERROR' ] )( 'reports %s when the client import fails before sign-in finishes', async errorCode => {
            const loadClient = jest.fn( () => { throw new Error( 'Client unavailable' ); } );
            jest.doMock( 'https://apps.example.com/broken/dist/embedded-index.js', loadClient, { virtual: true } );
            getResolvedMendixConfiguration.mockReturnValue( { url: 'https://apps.example.com/broken/', parameters: {} } );
            let finishSession;
            ensureHasValidSession.mockImplementationOnce( () => new Promise( ( resolve, reject ) => {
                finishSession = errorCode === 'POPUP_BLOCKED' ? () => reject( new MendixEmbeddedError( errorCode ) ) : resolve;
            } ) );

            const pending = mount();
            await waitFor( () => expect( loadClient ).toHaveBeenCalled() );
            finishSession();
            expect( await pending ).toEqual( { errorCode } );
            expect( registerMendixLogout ).toHaveBeenCalledTimes( errorCode === 'POPUP_BLOCKED' ? 0 : 1 );
            expect( renderApp ).not.toHaveBeenCalled();
        } );

        it( 'aborts authentication when the component is unmounted', async() => {
            let finishSession;
            ensureHasValidSession.mockImplementation( () => new Promise( resolve => { finishSession = resolve; } ) );
            const pending = mount();
            const signal = ensureHasValidSession.mock.calls[0][2];
            mendixCleanupFunction( refs( containerRef ) );
            finishSession();
            await pending;
            expect( signal?.aborted ).toBe( true );
            expect( renderApp ).not.toHaveBeenCalled();
        } );

        it( 'uses the latest selection while the same app is loading', async() => {
            let finishSession;
            ensureHasValidSession.mockImplementationOnce( () => new Promise( resolve => { finishSession = resolve; } ) );
            const first = mount();
            await waitFor( () => expect( finishSession ).toBeDefined() );
            const signal = ensureHasValidSession.mock.calls[0][2];
            const updates = [ 'B', 'C' ].map( uid => {
                getResolvedMendixConfiguration.mockReturnValue( {
                    url: 'https://apps.example.com/', parameters: { uid }
                } );
                return mount();
            } );
            expect( signal.aborted ).toBe( false );
            expect( ensureHasValidSession ).toHaveBeenCalledTimes( 1 );
            expect( renderApp ).not.toHaveBeenCalled();

            finishSession();
            await Promise.all( [ first, ...updates ] );
            await mount();
            expect( renderApp ).toHaveBeenCalledTimes( 1 );
            expect( renderApp.mock.calls[0][1].parameters ).toEqual( { uid: 'C' } );
        } );

        it.each( [
            [ 'https://apps.example.com/other/', undefined ],
            [ 'https://apps.example.com/', 'P2512.2025082800' ]
        ] )( 'starts fresh when the app or sign-in flow changes to %s %s', async( url, version ) => {
            let finishSession;
            ensureHasValidSession.mockImplementationOnce( () => new Promise( resolve => { finishSession = resolve; } ) );
            const first = mount();
            const signal = ensureHasValidSession.mock.calls[0][2];
            getResolvedMendixConfiguration.mockReturnValue( { url, parameters: { uid: 'A' } } );
            ensureHasValidSession.mockRejectedValueOnce( new MendixEmbeddedError( 'LOGIN_FAILED' ) );
            const result = await mountMendix( refs( containerRef ), null, {}, reload, version );
            expect( signal.aborted ).toBe( true );
            expect( result ).toEqual( { errorCode: 'LOGIN_FAILED' } );
            finishSession();
            await first;
            expect( renderApp ).not.toHaveBeenCalled();
        } );

        it( 'detaches the app and its reload listener even if unmount throws', async() => {
            const error = new Error( 'Unmount failed' );
            const unmount = jest.fn( () => { throw error; } );
            renderApp.mockReturnValue( unmount );
            await mount();
            const appContainer = renderApp.mock.calls[0][0];
            // Exceptions in DOM event listeners are reported on window, not by abort().
            onUnmountError = event => {
                if ( event.error === error ) {
                    event.preventDefault();
                }
            };
            window.addEventListener( 'error', onUnmountError );
            mendixCleanupFunction( refs( containerRef ) );
            expect( containerRef.current.childElementCount ).toBe( 0 );
            appContainer.dispatchEvent( new Event( 'embedded-app-reload' ) );
            expect( reload ).not.toHaveBeenCalled();
            mendixCleanupFunction( refs( containerRef ) );
            expect( unmount ).toHaveBeenCalledTimes( 1 );
        } );

        it( 'isolates a slow old render from the next application', async() => {
            let finishRender;
            renderApp.mockImplementationOnce( () => new Promise( resolve => { finishRender = resolve; } ) );
            const first = mount();
            // Wait for the mocked remote module to be imported and render to start.
            await waitFor( () => expect( renderApp ).toHaveBeenCalledTimes( 1 ) );
            const oldContainer = renderApp.mock.calls[0][0];
            getResolvedMendixConfiguration.mockReturnValue( {
                url: 'https://apps.example.com/', parameters: { uid: 'B' }
            } );
            renderApp.mockImplementationOnce( container => { container.textContent = 'New app'; } );
            await mount();
            const newContainer = renderApp.mock.calls[1][0];
            finishRender( () => { oldContainer.textContent = ''; } );
            await first;
            expect( newContainer ).not.toBe( oldContainer );
            expect( containerRef.current.textContent ).toBe( 'New app' );
        } );

        it( 'removes a failed render and allows another load', async() => {
            renderApp.mockImplementationOnce( container => {
                container.textContent = 'Partial app';
                throw new Error( 'Render failed' );
            } );
            const result = await mount();
            expect( result.errorCode ).toBe( 'UNEXPECTED_ERROR' );
            expect( containerRef.current.childElementCount ).toBe( 0 );

            renderApp.mockImplementationOnce( container => { container.textContent = 'Retry succeeded'; } );
            await mount();
            expect( containerRef.current.textContent ).toBe( 'Retry succeeded' );
        } );

        it( 'ignores an old render failure after a new app has mounted', async() => {
            let rejectRender;
            renderApp.mockImplementationOnce( () => new Promise( ( _resolve, reject ) => { rejectRender = reject; } ) );
            const first = mount();
            await waitFor( () => expect( renderApp ).toHaveBeenCalledTimes( 1 ) );
            getResolvedMendixConfiguration.mockReturnValue( {
                url: 'https://apps.example.com/', parameters: { uid: 'B' }
            } );
            const unmount = jest.fn();
            renderApp.mockImplementationOnce( container => {
                container.textContent = 'New app';
                return unmount;
            } );
            await mount();
            rejectRender( new Error( 'Old render failed' ) );
            expect( await first ).toBeUndefined();
            expect( containerRef.current.textContent ).toBe( 'New app' );
            expect( unmount ).not.toHaveBeenCalled();
        } );

        it( 'handles reload once and removes the listener during cleanup', async() => {
            const unmount = jest.fn();
            renderApp.mockReturnValue( unmount );
            await mount();
            const appContainer = renderApp.mock.calls[0][0];
            appContainer.dispatchEvent( new Event( 'embedded-app-reload' ) );
            appContainer.dispatchEvent( new Event( 'embedded-app-reload' ) );
            expect( reload ).toHaveBeenCalledTimes( 1 );
            expect( unmount ).toHaveBeenCalledTimes( 1 );
        } );
    } );
} );
