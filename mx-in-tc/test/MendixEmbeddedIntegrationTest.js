/* global global */
import './setupAbortSignal';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { renderWithCtx } from '@swf/core/test/testUtils';
import { createStore } from 'redux';
import { _dispatchCtx } from 'js/reactAppCtx';
import localizationService from 'js/awDuiLocalizationService';
import soaService from 'soa/kernel/soaService';
import MendixEmbedded from 'viewmodel/MendixEmbeddedViewModel';
import { ensureHasValidSession } from '../src/js/mendixEmbeddedAuthentication';
import { MendixEmbeddedError } from '../src/js/mendixEmbeddedUtils';
import { render as renderApp } from 'https://apps.example.com/dist/embedded-index.js';

jest.mock( 'soa/kernel/soaService', () => ( { post: jest.fn() } ) );

jest.mock( '../src/js/mendixEmbeddedAuthentication', () => ( {
    ...jest.requireActual( '../src/js/mendixEmbeddedAuthentication' ),
    ensureHasValidSession: jest.fn()
} ) );

jest.mock( '../src/js/mendixEmbeddedLogout', () => ( {
    registerMendixLogout: jest.fn()
} ) );

jest.mock(
    'https://apps.example.com/dist/embedded-index.js',
    () => ( {
        render: jest.fn()
    } ),
    { virtual: true }
);

describe( 'mendixEmbedded integration', () => {
    const originalFetch = global.fetch;
    beforeEach( () => {
        jest.clearAllMocks();
        ensureHasValidSession.mockResolvedValue();
        soaService.post
            .mockReset()
            .mockRejectedValue( new Error( 'Token service unavailable' ) );
    } );

    afterEach( () => {
        global.fetch = originalFetch;
        jest.restoreAllMocks();
    } );

    it( 'mounts a remote app through SWF and cleans up when removed', async() => {
        const cleanup = jest.fn();
        renderApp.mockReturnValue( cleanup );
        const view = renderWithCtx(
            <MendixEmbedded config='https://apps.example.com/' />
        );
        await waitFor( () => expect( renderApp ).toHaveBeenCalledTimes( 1 ) );
        expect( view.container.contains( renderApp.mock.calls[0][0] ) ).toBe( true );
        act( () =>
            renderApp.mock.calls[0][0].dispatchEvent(
                new Event( 'embedded-app-reload' )
            )
        );
        await waitFor( () => expect( renderApp ).toHaveBeenCalledTimes( 2 ) );
        await act( async() => view.unmount() );
        expect( cleanup ).toHaveBeenCalledTimes( 2 );
        expect( ensureHasValidSession.mock.calls[1][2].aborted ).toBe( true );
    } );

    it( 'renders the popup error and retries only the embedded app', async() => {
        ensureHasValidSession.mockRejectedValueOnce( new MendixEmbeddedError( 'POPUP_BLOCKED' ) );
        renderApp.mockReturnValue( jest.fn() );
        const view = renderWithCtx(
            <MendixEmbedded config='https://apps.example.com/' />
        );
        const retry = await view.findByRole( 'button', { name: 'Continue' } );
        fireEvent.click( retry );
        await waitFor( () => {
            expect( renderApp ).toHaveBeenCalledTimes( 1 );
            expect( view.queryByRole( 'button', { name: 'Continue' } ) ).toBeNull();
        } );
    } );

    it( 'keeps an initial configuration error while the error panel loads translations', async() => {
        const populateI18nMap =
            localizationService.populateI18nMap.bind( localizationService );
        let pendingTranslations;
        jest
            .spyOn( localizationService, 'populateI18nMap' )
            .mockImplementation( ( ...args ) => {
                if ( args[0].INVALID_URL ) {
                    return new Promise( ( resolve ) => {
                        pendingTranslations = { resolve, args };
                    } );
                }
                return populateI18nMap( ...args );
            } );
        const view = renderWithCtx( <MendixEmbedded config='invalid URL' /> );
        await waitFor( () => expect( pendingTranslations ).toBeDefined() );
        await act( async() =>
            pendingTranslations.resolve(
                await populateI18nMap( ...pendingTranslations.args )
            )
        );
        await view.findByText( 'The Mendix application URL is invalid.' );
        expect( ensureHasValidSession ).not.toHaveBeenCalled();
        expect( renderApp ).not.toHaveBeenCalled();
    } );

    it( 'uses XRT configuration and resolves mapped context values', async() => {
        renderApp.mockReturnValue( jest.fn() );
        renderWithCtx(
            <MendixEmbedded
                subPanelContext={{
                    declarativeKeyContext:
                        'https://apps.example.com/?uid={selected.uid}&mode=edit'
                }}
            />,
            { initialState: { selected: { uid: 'UID-456' } } }
        );
        await waitFor( () =>
            expect( renderApp ).toHaveBeenCalledWith(
                expect.any( HTMLElement ),
                expect.objectContaining( {
                    remoteUrl: 'https://apps.example.com/',
                    minHeight: '100vh',
                    parameters: { uid: 'UID-456', mode: 'edit' }
                } )
            )
        );
    } );

    it( 'renders only the latest selection when the context changes during sign-in', async() => {
        let finishSession;
        ensureHasValidSession.mockImplementationOnce( () => new Promise( resolve => { finishSession = resolve; } ) );
        renderApp.mockReturnValue( jest.fn() );
        const store = createStore( _dispatchCtx, { selected: { uid: 'A' } } );
        const view = renderWithCtx( <MendixEmbedded config='https://apps.example.com/?uid={selected.uid}' />, { store } );
        await waitFor( () => expect( finishSession ).toBeDefined() );

        const select = value => act( async() => { store.dispatch( { type: 'update', path: 'selected.uid', value } ); } );
        await select( 'B' );
        await select( 'C' );
        expect( renderApp ).not.toHaveBeenCalled();
        await act( async() => finishSession() );
        await waitFor( () => expect( renderApp ).toHaveBeenCalledTimes( 1 ) );
        expect( renderApp.mock.calls[0][1].parameters ).toEqual( { uid: 'C' } );
        expect( ensureHasValidSession ).toHaveBeenCalledTimes( 1 );
        await act( async() => view.unmount() );
    } );

    it( 'falls back to the generic localized message for errors without a code', async() => {
        ensureHasValidSession.mockRejectedValueOnce( new Error( 'network down' ) );
        const view = renderWithCtx(
            <MendixEmbedded config='https://apps.example.com/' />
        );
        expect( await view.findByText( 'An unexpected error occurred.' ) ).toBeTruthy();
    } );

    it( 'reports unsupported object parameters without starting authentication', async() => {
        const view = renderWithCtx(
            <MendixEmbedded config='https://apps.example.com/?item={selected}' />,
            {
                initialState: { selected: { uid: 'UID-456' } }
            }
        );
        await view.findByText(
            'Mendix parameters must resolve to strings, numbers, or booleans.'
        );
        expect( ensureHasValidSession ).not.toHaveBeenCalled();
        expect( renderApp ).not.toHaveBeenCalled();
    } );

    it( 'loads the app only after the token exchange creates a session', async() => {
        ensureHasValidSession.mockImplementation(
            jest.requireActual( '../src/js/mendixEmbeddedAuthentication' ).ensureHasValidSession
        );
        soaService.post.mockResolvedValue( {
            clientUserAccessTokens: [ { clientID: '', token: 'test-access-token' } ]
        } );
        let finishExchange;
        global.fetch = jest
            .fn()
            .mockResolvedValueOnce( { ok: true, status: 200, json: async() => false } )
            .mockResolvedValueOnce( { ok: true, text: async() => 'current-session' } )
            .mockImplementationOnce(
                () =>
                    new Promise( ( resolve ) => {
                        finishExchange = resolve;
                    } )
            );
        renderApp.mockReturnValue( jest.fn() );
        const openPopup = jest.spyOn( window, 'open' );
        renderWithCtx( <MendixEmbedded config='https://apps.example.com/' />, {
            initialState: { tcSessionData: { TCServerVersion: 'P2612.2026082800' } }
        } );

        await waitFor( () => expect( finishExchange ).toBeDefined() );
        expect( global.fetch.mock.calls[0][0].pathname ).toBe(
            '/rest/mx-in-aw/v1/validate-session'
        );
        expect( global.fetch.mock.calls[2][0].pathname ).toBe(
            '/rest/mx-in-aw/v1/token-login'
        );
        expect( renderApp ).not.toHaveBeenCalled();
        await act( async() =>
            finishExchange( { ok: true, status: 200, text: async() => '' } )
        );

        await waitFor( () => expect( renderApp ).toHaveBeenCalledTimes( 1 ) );
        expect( global.fetch ).toHaveBeenCalledTimes( 3 );
        expect( openPopup ).not.toHaveBeenCalled();
    } );

    it( 'uses popup SSO instead of the token exchange before Teamcenter 2612', async() => {
        ensureHasValidSession.mockImplementation(
            jest.requireActual( '../src/js/mendixEmbeddedAuthentication' ).ensureHasValidSession
        );
        jest.spyOn( document, 'hasFocus' ).mockReturnValue( true );
        global.fetch = jest
            .fn()
            .mockResolvedValueOnce( { ok: true, status: 200, json: async() => false } )
            .mockResolvedValueOnce( { ok: true, text: async() => 'current-session' } )
            .mockResolvedValueOnce( { ok: true, status: 200, json: async() => true } );
        const openPopup = jest.spyOn( window, 'open' ).mockReturnValue( { closed: true } );
        renderApp.mockReturnValue( jest.fn() );
        renderWithCtx( <MendixEmbedded config='https://apps.example.com/' />, {
            initialState: { tcSessionData: { TCServerVersion: 'P2512.2025082800' } }
        } );

        await waitFor( () => expect( renderApp ).toHaveBeenCalledTimes( 1 ) );
        expect( openPopup ).toHaveBeenCalledTimes( 1 );
        expect( soaService.post ).not.toHaveBeenCalled();
        expect(
            global.fetch.mock.calls.some( ( [ url ] ) => url.pathname === '/rest/mx-in-aw/v1/token-login' )
        ).toBe( false );
    } );

    it( 'shows the localized runtime URL error when session validation cannot be reached', async() => {
        ensureHasValidSession.mockImplementation(
            jest.requireActual( '../src/js/mendixEmbeddedAuthentication' ).ensureHasValidSession
        );
        global.fetch = jest
            .fn()
            .mockRejectedValue( new TypeError( 'Failed to fetch' ) );
        const openPopup = jest.spyOn( window, 'open' ).mockReturnValue( null );
        const view = renderWithCtx(
            <MendixEmbedded config='https://apps.example.com/' />
        );

        await view.findByText(
            'Cannot reach the Mendix runtime at the configured URL. Check that the URL is correct and the runtime is running.'
        );
        expect( global.fetch ).toHaveBeenCalledTimes( 1 );
        expect( openPopup ).not.toHaveBeenCalled();
        expect( renderApp ).not.toHaveBeenCalled();
        expect( view.queryByText( 'Allow Popups to Continue' ) ).toBeNull();
    } );
} );
