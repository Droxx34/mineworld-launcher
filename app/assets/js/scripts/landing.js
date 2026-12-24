/**
 * Script for landing.ejs
 */
// Requirements
const { URL }                 = require('url')
const {
    MojangRestAPI,
    getServerStatus
}                             = require('helios-core/mojang')
const {
    RestResponseStatus,
    isDisplayableError,
    validateLocalFile
}                             = require('helios-core/common')
const {
    FullRepair,
    DistributionIndexProcessor,
    MojangIndexProcessor,
    downloadFile
}                             = require('helios-core/dl')
const {
    validateSelectedJvm,
    ensureJavaDirIsRoot,
    javaExecFromRoot,
    latestOpenJDK,
    extractJdk,
    getWin32Discoverers,
    getDarwinDiscoverers,
    getLinuxDiscoverers,
    Win32RegistryJavaDiscoverer,
    resolveJvmSettings,
    filterApplicableJavaPaths,
    rankApplicableJvms
}                             = require('helios-core/java')
const Registre                = require('winreg')

// Internal Requirements
const DiscordWrapper          = require('./assets/js/discordwrapper')
const ProcessBuilder          = require('./assets/js/processbuilder')

// Launch Elements
const launch_content          = document.getElementById('launch_content')
const launch_details          = document.getElementById('launch_details')
const launch_progress         = document.getElementById('launch_progress')
const launch_progress_label   = document.getElementById('launch_progress_label')
const launch_details_text     = document.getElementById('launch_details_text')
const server_selection_button = document.getElementById('server_selection_button')
const user_text               = document.getElementById('user_text')

const loggerLanding = LoggerUtil.getLogger('Landing')

/* Launch Progress Wrapper Functions */

/**
 * Show/hide the loading area.
 * 
 * @param {boolean} loading True if the loading area should be shown, otherwise false.
 */
function toggleLaunchArea(loading){
    // MineWorld : la barre de progression prend la place de « Prêt à jouer », le bouton JOUER reste visible (grisé).
    const pret = document.getElementById('mwEtatMod')
    const bouton = document.getElementById('launch_button')
    if(loading){
        launch_details.style.display = 'flex'
        if(pret != null) pret.style.display = 'none'
        bouton.setAttribute('encours', '')
    } else {
        launch_details.style.display = 'none'
        if(pret != null) pret.style.display = 'flex'
        bouton.removeAttribute('encours')
    }
    mwMajBouton()
}

/**
 * Set the details text of the loading area.
 * 
 * @param {string} details The new text for the loading details.
 */
function setLaunchDetails(details){
    launch_details_text.innerHTML = details
}

/**
 * Set the value of the loading progress bar and display that value.
 * 
 * @param {number} percent Percentage (0-100)
 */
function setLaunchPercentage(percent){
    launch_progress.setAttribute('max', 100)
    launch_progress.setAttribute('value', percent)
    launch_progress_label.innerHTML = percent + '%'
}

/**
 * Set the value of the OS progress bar and display that on the UI.
 * 
 * @param {number} percent Percentage (0-100)
 */
function setDownloadPercentage(percent){
    remote.getCurrentWindow().setProgressBar(percent/100)
    setLaunchPercentage(percent)
}

/**
 * Enable or disable the launch button.
 * 
 * @param {boolean} val True to enable, false to disable.
 */
function setLaunchEnabled(val){
    mwServeurPret = val
    mwMajBouton()
}

/**
 * MineWorld (20/11/2026 ; 22/12/2026 : un jeu par compte ; 23/12/2026 : jeux en plus) : les Minecraft ouverts. Pour un
 * compte déjà en jeu, le bouton reste grisé (« MINECRAFT EST LANCÉ ») jusqu'à la fermeture de son jeu ; pour un autre
 * compte, il redevient JOUER.
 */
const mwJeux = new Map()   // « compte#numéro » → processus du jeu (1 = jeu normal, 2 et 3 = jeux en plus)
const MW_DERNIER_JEU = 3   // comme le serveur : deux jeux en plus au maximum
let mwNumero = 1           // numéro du lancement en cours
let mwServeurPret = true
let mwClicEnCours = false

const mwCleJeu = (uuid, numero) => uuid + '#' + numero

/** Numéros des jeux ouverts avec ce compte. */
function mwNumerosOuverts(uuid){
    const numeros = []
    for(let n = 1; n <= MW_DERNIER_JEU; n++){
        if(mwJeux.has(mwCleJeu(uuid, n))) numeros.push(n)
    }
    return numeros
}

/** Premier numéro libre pour un jeu en plus, ou 0 (jeu normal fermé, ou maximum atteint). */
function mwNumeroLibre(uuid){
    if(!mwJeux.has(mwCleJeu(uuid, 1))) return 0
    for(let n = 2; n <= MW_DERNIER_JEU; n++){
        if(!mwJeux.has(mwCleJeu(uuid, n))) return n
    }
    return 0
}

/** Pour « TES COMPTES » (mineworld-accueil.js) : jeux ouverts avec ce compte, et peut-on en ouvrir un de plus ? */
window.mwEtatJeux = uuid => ({
    ouverts: mwNumerosOuverts(uuid).length,
    normal: mwJeux.has(mwCleJeu(uuid, 1)),
    maximum: mwNumeroLibre(uuid) === 0,
    libre: mwServeurPret && !mwClicEnCours && !document.getElementById('launch_button').hasAttribute('encours')
})

/** Remet le bouton JOUER dans l'état du compte choisi. */
function mwMajBouton(){
    const compte = ConfigManager.getModeLancement() === 'officiel' ? null : ConfigManager.getSelectedAccount()
    const lance = compte != null && mwJeux.has(mwCleJeu(compte.uuid, 1))
    const bouton = document.getElementById('launch_button')
    bouton.toggleAttribute('jeulance', lance && !bouton.hasAttribute('encours'))
    bouton.disabled = !mwServeurPret || lance
    bouton.title = lance ? 'Ce compte est déjà en jeu. Choisis un autre compte pour ouvrir un deuxième Minecraft.' : ''
    if(typeof window.mwMajComptes === 'function') window.mwMajComptes()
}

/** Un Minecraft lancé par ce launcher tourne-t-il encore ? (uicore.js : pas de mise à jour du launcher pendant ce temps) */
window.mwJeuOuvert = () => mwJeux.size > 0

/** MineWorld (20/11/2026) : le launcher se range dans la barre des tâches au clic sur JOUER (la barre de progression y reste). */
function mwReduire(){
    try {
        remote.getCurrentWindow().minimize()
    } catch(e) { /* fenêtre indisponible */ }
}

/** MineWorld (20/11/2026) : en cas d'erreur, la fenêtre revient pour qu'on la voie. */
function mwRevenir(){
    try {
        const w = remote.getCurrentWindow()
        if(w.isMinimized()) w.restore()
        w.focus()
    } catch(e) { /* fenêtre indisponible */ }
}

// Bind launch button
document.getElementById('launch_button').addEventListener('click', () => mwLancer(false))

/** MineWorld (23/12/2026) : bouton « + Jeu en plus » : un autre Minecraft avec le compte choisi, déjà en jeu. */
window.mwJeuEnPlus = () => mwLancer(true)

async function mwLancer(enPlus){
    // MineWorld : mode « launcher officiel » (voir mineworld-accueil.js et mineworld-officiel.js).
    if(ConfigManager.getModeLancement() === 'officiel'){
        await window.mwLancerOfficiel()
        return
    }
    // MineWorld (22/12/2026) : un seul lancement à la fois, et jamais deux jeux normaux avec le même compte
    if(mwClicEnCours || document.getElementById('launch_button').hasAttribute('encours')){
        return
    }
    const compte = ConfigManager.getSelectedAccount()
    const numero = enPlus ? (compte != null && ConfigManager.getJeuxEnPlus() ? mwNumeroLibre(compte.uuid) : 0) : 1
    if(numero === 0 || (compte != null && mwJeux.has(mwCleJeu(compte.uuid, numero)))){
        mwMajBouton()
        return
    }
    mwNumero = numero
    // MineWorld : sans compte choisi, JOUER mène à la connexion Microsoft au lieu de lancer le jeu.
    if(ConfigManager.getSelectedAccount() == null){
        loginOptionsCancelEnabled(true)
        loginOptionsViewOnLoginSuccess = VIEWS.landing
        loginOptionsViewOnLoginCancel = VIEWS.loginOptions
        loginOptionsViewOnCancel = VIEWS.landing
        switchView(getCurrentView(), VIEWS.loginOptions)
        return
    }
    loggerLanding.info('Launching game..')
    // MineWorld (20/11/2026) : à chaque clic sur JOUER, on cherche une mise à jour du launcher (elle s'installe
    // après la partie) et on revalide le compte (jeton rafraîchi s'il a expiré ou si Minecraft le refuse).
    try {
        ipcRenderer.send('autoUpdateAction', 'checkForUpdate')
    } catch(e) { /* pas de recherche possible */ }
    if(typeof validateSelectedAccount === 'function'){
        mwClicEnCours = true
        try {
            await AuthManager.verifierJeton()
            if(!await validateSelectedAccount()){
                return
            }
        } catch(e) {
            loggerLanding.warn('Validation du compte impossible, on continue.', e)
        } finally {
            mwClicEnCours = false
            mwMajBouton()
        }
    }
    try {
        const server = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
        const jExe = ConfigManager.getJavaExecutable(ConfigManager.getSelectedServer())
        if(jExe == null){
            await asyncSystemScan(server.effectiveJavaOptions)
        } else {

            setLaunchDetails(Lang.queryJS('landing.launch.pleaseWait'))
            toggleLaunchArea(true)
            setLaunchPercentage(0, 100)

            const details = await validateSelectedJvm(ensureJavaDirIsRoot(jExe), server.effectiveJavaOptions.supported)
            if(details != null){
                loggerLanding.info('Jvm Details', details)
                await dlAsync()

            } else {
                await asyncSystemScan(server.effectiveJavaOptions)
            }
        }
    } catch(err) {
        loggerLanding.error('Unhandled error in during launch process.', err)
        showLaunchFailure(Lang.queryJS('landing.launch.failureTitle'), Lang.queryJS('landing.launch.failureText'))
    }
}

// Bind settings button
document.getElementById('settingsMediaButton').onclick = async e => {
    await prepareSettings()
    switchView(getCurrentView(), VIEWS.settings)
}

// Bind avatar overlay button.
document.getElementById('avatarOverlay').onclick = async e => {
    // MineWorld (17/11/2026) : la carte du compte ouvre nos Paramètres, onglet Compte.
    window.mwAller('parametres')
    if(typeof window.mwOnglet === 'function') window.mwOnglet('compte')
}

// Bind selected account
function updateSelectedAccount(authUser){
    mwMajBouton()
    // MineWorld : tête du joueur et badge du type de compte dans la carte en bas du menu.
    let username = Lang.queryJS('landing.selectedAccount.noAccountSelected')
    const avatar = document.getElementById('avatarContainer')
    avatar.style.backgroundImage = ''
    if(ConfigManager.getModeLancement() === 'officiel'){
        // le compte est celui du launcher officiel : on ne l'affiche pas ici
        avatar.style.backgroundImage = 'url(\'assets/images/icone_profil.png\')'
        document.getElementById('mwCompte').setAttribute('officiel', '')
        user_text.textContent = 'Compte Minecraft'
        return
    }
    if(authUser != null){
        if(authUser.displayName != null){
            username = authUser.displayName
        }
        if(authUser.uuid != null && /^[0-9a-fA-F-]{32,36}$/.test(authUser.uuid)){
            avatar.style.backgroundImage = `url('https://mc-heads.net/avatar/${authUser.uuid}/64')`
        }
        document.getElementById('mwCompteType').textContent = authUser.type === 'microsoft' ? 'Microsoft' : 'Hors ligne'
    }
    document.getElementById('mwCompte').toggleAttribute('connecte', authUser != null)
    document.getElementById('mwCompte').toggleAttribute('officiel', ConfigManager.getModeLancement() === 'officiel')
    user_text.textContent = username
}
updateSelectedAccount(ConfigManager.getSelectedAccount())

// Bind selected server
function updateSelectedServer(serv){
    if(getCurrentView() === VIEWS.settings){
        fullSettingsSave()
    }
    ConfigManager.setSelectedServer(serv != null ? serv.rawServer.id : null)
    ConfigManager.save()
    server_selection_button.innerHTML = '&#8226; ' + (serv != null ? serv.rawServer.name : Lang.queryJS('landing.noSelection'))
    if(getCurrentView() === VIEWS.settings){
        animateSettingsTabRefresh()
    }
    setLaunchEnabled(serv != null)
}
// Real text is set in uibinder.js on distributionIndexDone.
server_selection_button.innerHTML = '&#8226; ' + Lang.queryJS('landing.selectedServer.loading')
server_selection_button.onclick = async e => {
    e.target.blur()
    await toggleServerSelection(true)
}

// Update Mojang Status Color
const refreshMojangStatuses = async function(){
    loggerLanding.info('Refreshing Mojang Statuses..')

    let status = 'grey'
    let tooltipEssentialHTML = ''
    let tooltipNonEssentialHTML = ''

    const response = await MojangRestAPI.status()
    let statuses
    if(response.responseStatus === RestResponseStatus.SUCCESS) {
        statuses = response.data
    } else {
        loggerLanding.warn('Unable to refresh Mojang service status.')
        statuses = MojangRestAPI.getDefaultStatuses()
    }
    
    greenCount = 0
    greyCount = 0

    for(let i=0; i<statuses.length; i++){
        const service = statuses[i]

        const tooltipHTML = `<div class="mojangStatusContainer">
            <span class="mojangStatusIcon" style="color: ${MojangRestAPI.statusToHex(service.status)};">&#8226;</span>
            <span class="mojangStatusName">${service.name}</span>
        </div>`
        if(service.essential){
            tooltipEssentialHTML += tooltipHTML
        } else {
            tooltipNonEssentialHTML += tooltipHTML
        }

        if(service.status === 'yellow' && status !== 'red'){
            status = 'yellow'
        } else if(service.status === 'red'){
            status = 'red'
        } else {
            if(service.status === 'grey'){
                ++greyCount
            }
            ++greenCount
        }

    }

    if(greenCount === statuses.length){
        if(greyCount === statuses.length){
            status = 'grey'
        } else {
            status = 'green'
        }
    }
    
    document.getElementById('mojangStatusEssentialContainer').innerHTML = tooltipEssentialHTML
    document.getElementById('mojangStatusNonEssentialContainer').innerHTML = tooltipNonEssentialHTML
    document.getElementById('mojang_status_icon').style.color = MojangRestAPI.statusToHex(status)
}

const refreshServerStatus = async (fade = false) => {
    // MineWorld : point vert ou gris, « Serveur en ligne » et le nombre de joueurs (textes posés en texte simple).
    loggerLanding.info('Refreshing Server Status')
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())

    let enLigne = false
    let detail = 'Réessaie dans un moment'

    try {
        const servStat = await getServerStatus(47, serv.hostname, serv.port)
        enLigne = true
        const n = servStat.players.online
        detail = n === 0 ? 'Personne pour l\'instant' : (n === 1 ? '1 joueur connecté' : n + ' joueurs connectés')
    } catch (err) {
        loggerLanding.warn('Unable to refresh server status, assuming offline.')
        loggerLanding.debug(err)
    }
    document.getElementById('server_status_wrapper').toggleAttribute('enligne', enLigne)
    document.getElementById('landingPlayerLabel').textContent = enLigne ? 'Serveur en ligne' : 'Serveur hors ligne'
    document.getElementById('player_count').textContent = detail
}

refreshMojangStatuses()
// Server Status is refreshed in uibinder.js on distributionIndexDone.

// Refresh statuses every hour. The status page itself refreshes every day so...
let mojangStatusListener = setInterval(() => refreshMojangStatuses(true), 60*60*1000)
// Set refresh rate to once every 5 minutes.
let serverStatusListener = setInterval(() => refreshServerStatus(true), 300000)

/**
 * Shows an error overlay, toggles off the launch area.
 * 
 * @param {string} title The overlay title.
 * @param {string} desc The overlay description.
 */
function showLaunchFailure(title, desc){
    mwRevenir()
    setOverlayContent(
        title,
        desc,
        Lang.queryJS('landing.launch.okay')
    )
    setOverlayHandler(null)
    toggleOverlay(true)
    toggleLaunchArea(false)
}

/* System (Java) Scan */

/**
 * MineWorld (13/11/2026) : recherche de Java, comme discoverBestJvmInstallation de helios-core 2.3.0, mais sans son
 * lecteur du registre Windows. Celui-ci plante quand une clé Java n'a pas de valeur « JavaHome » (TypeError dans un
 * rappel de winreg) : la recherche ne finissait jamais et le bouton restait sur « EN COURS… ».
 */
function javaDuRegistre(){
    const cles = [
        '\\SOFTWARE\\JavaSoft\\Java Runtime Environment',
        '\\SOFTWARE\\JavaSoft\\Java Development Kit',
        '\\SOFTWARE\\JavaSoft\\JRE',
        '\\SOFTWARE\\JavaSoft\\JDK'
    ]
    const lire = (cle) => new Promise((fini) => {
        try {
            new Registre({ hive: Registre.HKLM, key: cle, arch: 'x64' }).keys((err, sous) => {
                if(err || !Array.isArray(sous) || sous.length === 0){
                    fini([])
                    return
                }
                Promise.all(sous.map(k => new Promise((r) => {
                    try {
                        k.get('JavaHome', (e, v) => r(!e && v != null && typeof v.value === 'string' ? v.value : null))
                    } catch(ex) {
                        r(null)
                    }
                }))).then(l => fini(l.filter(x => x != null && x.length > 0 && !x.includes('(x86)'))))
            })
        } catch(ex) {
            fini([])
        }
    })
    return Promise.all(cles.map(lire)).then(l => l.flat())
}

function avecDelai(promesse, ms, parDefaut){
    return Promise.race([promesse, new Promise(r => setTimeout(() => r(parDefaut), ms))])
}

async function chercherJava(dataDir, semverRange){
    let decouvreurs = []
    if(process.platform === 'win32'){
        decouvreurs = (await getWin32Discoverers(dataDir)).filter(d => !(d instanceof Win32RegistryJavaDiscoverer))
        decouvreurs.push({ discover: javaDuRegistre })
    } else if(process.platform === 'darwin'){
        decouvreurs = await getDarwinDiscoverers(dataDir)
    } else if(process.platform === 'linux'){
        decouvreurs = await getLinuxDiscoverers(dataDir)
    }
    const chemins = new Set()
    for(const d of decouvreurs){
        try {
            for(const c of await avecDelai(d.discover(), 20000, [])){
                chemins.add(c)
            }
        } catch(err) {
            loggerLanding.warn('Recherche de Java : une source a échoué.', err)
        }
    }
    const details = filterApplicableJavaPaths(await resolveJvmSettings([...chemins]), semverRange)
    rankApplicableJvms(details)
    return details.length > 0 ? details[0] : null
}

/**
 * Asynchronously scan the system for valid Java installations.
 * 
 * @param {boolean} launchAfter Whether we should begin to launch after scanning. 
 */
async function asyncSystemScan(effectiveJavaOptions, launchAfter = true){

    setLaunchDetails(Lang.queryJS('landing.systemScan.checking'))
    toggleLaunchArea(true)
    setLaunchPercentage(0, 100)

    const jvmDetails = await chercherJava(
        ConfigManager.getDataDirectory(),
        effectiveJavaOptions.supported
    )

    if(jvmDetails == null) {
        // If the result is null, no valid Java installation was found.
        // Show this information to the user.
        setOverlayContent(
            Lang.queryJS('landing.systemScan.noCompatibleJava'),
            Lang.queryJS('landing.systemScan.installJavaMessage', { 'major': effectiveJavaOptions.suggestedMajor }),
            Lang.queryJS('landing.systemScan.installJava'),
            Lang.queryJS('landing.systemScan.installJavaManually')
        )
        setOverlayHandler(() => {
            setLaunchDetails(Lang.queryJS('landing.systemScan.javaDownloadPrepare'))
            toggleOverlay(false)
            
            try {
                downloadJava(effectiveJavaOptions, launchAfter)
            } catch(err) {
                loggerLanding.error('Unhandled error in Java Download', err)
                showLaunchFailure(Lang.queryJS('landing.systemScan.javaDownloadFailureTitle'), Lang.queryJS('landing.systemScan.javaDownloadFailureText'))
            }
        })
        setDismissHandler(() => {
            $('#overlayContent').fadeOut(250, () => {
                //$('#overlayDismiss').toggle(false)
                setOverlayContent(
                    Lang.queryJS('landing.systemScan.javaRequired', { 'major': effectiveJavaOptions.suggestedMajor }),
                    Lang.queryJS('landing.systemScan.javaRequiredMessage', { 'major': effectiveJavaOptions.suggestedMajor }),
                    Lang.queryJS('landing.systemScan.javaRequiredDismiss'),
                    Lang.queryJS('landing.systemScan.javaRequiredCancel')
                )
                setOverlayHandler(() => {
                    toggleLaunchArea(false)
                    toggleOverlay(false)
                })
                setDismissHandler(() => {
                    toggleOverlay(false, true)

                    asyncSystemScan(effectiveJavaOptions, launchAfter)
                })
                $('#overlayContent').fadeIn(250)
            })
        })
        toggleOverlay(true, true)
    } else {
        // Java installation found, use this to launch the game.
        const javaExec = javaExecFromRoot(jvmDetails.path)
        ConfigManager.setJavaExecutable(ConfigManager.getSelectedServer(), javaExec)
        ConfigManager.save()

        // We need to make sure that the updated value is on the settings UI.
        // Just incase the settings UI is already open.
        settingsJavaExecVal.value = javaExec
        await populateJavaExecDetails(settingsJavaExecVal.value)

        // TODO Callback hell, refactor
        // TODO Move this out, separate concerns.
        if(launchAfter){
            await dlAsync()
        }
    }

}

async function downloadJava(effectiveJavaOptions, launchAfter = true) {

    // TODO Error handling.
    // asset can be null.
    const asset = await latestOpenJDK(
        effectiveJavaOptions.suggestedMajor,
        ConfigManager.getDataDirectory(),
        effectiveJavaOptions.distribution)

    if(asset == null) {
        throw new Error(Lang.queryJS('landing.downloadJava.findJdkFailure'))
    }

    let received = 0
    await downloadFile(asset.url, asset.path, ({ transferred }) => {
        received = transferred
        setDownloadPercentage(Math.trunc((transferred/asset.size)*100))
    })
    setDownloadPercentage(100)

    if(received != asset.size) {
        loggerLanding.warn(`Java Download: Expected ${asset.size} bytes but received ${received}`)
        if(!await validateLocalFile(asset.path, asset.algo, asset.hash)) {
            log.error(`Hashes do not match, ${asset.id} may be corrupted.`)
            // Don't know how this could happen, but report it.
            throw new Error(Lang.queryJS('landing.downloadJava.javaDownloadCorruptedError'))
        }
    }

    // Extract
    // Show installing progress bar.
    remote.getCurrentWindow().setProgressBar(2)

    // Wait for extration to complete.
    const eLStr = Lang.queryJS('landing.downloadJava.extractingJava')
    let dotStr = ''
    setLaunchDetails(eLStr)
    const extractListener = setInterval(() => {
        if(dotStr.length >= 3){
            dotStr = ''
        } else {
            dotStr += '.'
        }
        setLaunchDetails(eLStr + dotStr)
    }, 750)

    const newJavaExec = await extractJdk(asset.path)

    // Extraction complete, remove the loading from the OS progress bar.
    remote.getCurrentWindow().setProgressBar(-1)

    // Extraction completed successfully.
    ConfigManager.setJavaExecutable(ConfigManager.getSelectedServer(), newJavaExec)
    ConfigManager.save()

    clearInterval(extractListener)
    setLaunchDetails(Lang.queryJS('landing.downloadJava.javaInstalled'))

    // TODO Callback hell
    // Refactor the launch functions
    asyncSystemScan(effectiveJavaOptions, launchAfter)

}

// Is DiscordRPC enabled
let hasRPC = false
// Joined server regex
// Change this if your server uses something different.
const GAME_JOINED_REGEX = /\[.+\]: Sound engine started/
const GAME_LAUNCH_REGEX = /^\[.+\]: (?:MinecraftForge .+ Initialized|ModLauncher .+ starting: .+|Loading Minecraft .+ with Fabric Loader .+)$/
const MIN_LINGER = 5000
// MineWorld (22/12/2026) : si la ligne de démarrage du jeu n'est pas vue, le lancement est tenu pour fini après ce délai.
const MAX_LINGER = 30000

async function dlAsync(login = true) {

    // Login parameter is temporary for debug purposes. Allows testing the validation/downloads without
    // launching the game.

    const loggerLaunchSuite = LoggerUtil.getLogger('LaunchSuite')
    const numero = mwNumero

    setLaunchDetails(Lang.queryJS('landing.dlAsync.loadingServerInfo'))

    let distro

    try {
        distro = await DistroAPI.refreshDistributionOrFallback()
        onDistroRefresh(distro)
    } catch(err) {
        loggerLaunchSuite.error('Unable to refresh distribution index.', err)
        showLaunchFailure(Lang.queryJS('landing.dlAsync.fatalError'), Lang.queryJS('landing.dlAsync.unableToLoadDistributionIndex'))
        return
    }

    const serv = distro.getServerById(ConfigManager.getSelectedServer())
    // MineWorld (22/12/2026) : le compte est retenu dès le début, même si le joueur en choisit un autre pendant la préparation
    const authUser = ConfigManager.getSelectedAccount()

    if(login) {
        if(ConfigManager.getSelectedAccount() == null){
            loggerLanding.error('You must be logged into an account.')
            return
        }
    }

    setLaunchDetails(Lang.queryJS('landing.dlAsync.pleaseWait'))
    toggleLaunchArea(true)
    setLaunchPercentage(0, 100)
    if(login){
        mwReduire()
    }

    const fullRepairModule = new FullRepair(
        ConfigManager.getCommonDirectory(),
        ConfigManager.getInstanceDirectory(),
        ConfigManager.getLauncherDirectory(),
        ConfigManager.getSelectedServer(),
        DistroAPI.isDevMode()
    )

    fullRepairModule.spawnReceiver()

    fullRepairModule.childProcess.on('error', (err) => {
        loggerLaunchSuite.error('Error during launch', err)
        showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), err.message || Lang.queryJS('landing.dlAsync.errorDuringLaunchText'))
    })
    fullRepairModule.childProcess.on('close', (code, _signal) => {
        if(code !== 0){
            loggerLaunchSuite.error(`Full Repair Module exited with code ${code}, assuming error.`)
            showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), Lang.queryJS('landing.dlAsync.seeConsoleForDetails'))
        }
    })

    loggerLaunchSuite.info('Validating files.')
    setLaunchDetails(Lang.queryJS('landing.dlAsync.validatingFileIntegrity'))
    let invalidFileCount = 0
    try {
        invalidFileCount = await fullRepairModule.verifyFiles(percent => {
            setLaunchPercentage(percent)
        })
        setLaunchPercentage(100)
    } catch (err) {
        loggerLaunchSuite.error('Error during file validation.')
        showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringFileVerificationTitle'), err.displayable || Lang.queryJS('landing.dlAsync.seeConsoleForDetails'))
        return
    }
    

    if(invalidFileCount > 0) {
        loggerLaunchSuite.info('Downloading files.')
        setLaunchDetails(Lang.queryJS('landing.dlAsync.downloadingFiles'))
        setLaunchPercentage(0)
        try {
            await fullRepairModule.download(percent => {
                setDownloadPercentage(percent)
            })
            setDownloadPercentage(100)
        } catch(err) {
            loggerLaunchSuite.error('Error during file download.')
            showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringFileDownloadTitle'), err.displayable || Lang.queryJS('landing.dlAsync.seeConsoleForDetails'))
            return
        }
    } else {
        loggerLaunchSuite.info('No invalid files, skipping download.')
    }

    // Remove download bar.
    remote.getCurrentWindow().setProgressBar(-1)

    fullRepairModule.destroyReceiver()

    // MineWorld (17/11/2026) : signature du mod vérifiée et packs de textures activés, comme en mode officiel.
    try {
        await require('./assets/js/mineworld-officiel').preparerDirect(serv, ConfigManager.getInstanceDirectory())
    } catch(err) {
        loggerLaunchSuite.error('Préparation MineWorld refusée.', err)
        showLaunchFailure('Lancement impossible', err.message || 'Le mod MineWorld n\'a pas pu être vérifié.')
        return
    }

    setLaunchDetails(Lang.queryJS('landing.dlAsync.preparingToLaunch'))

    const mojangIndexProcessor = new MojangIndexProcessor(
        ConfigManager.getCommonDirectory(),
        serv.rawServer.minecraftVersion)
    const distributionIndexProcessor = new DistributionIndexProcessor(
        ConfigManager.getCommonDirectory(),
        distro,
        serv.rawServer.id
    )

    const modLoaderData = await distributionIndexProcessor.loadModLoaderVersionJson(serv)
    const versionData = await mojangIndexProcessor.getVersionJson()

    if(login) {
        loggerLaunchSuite.info(`Sending selected account (${authUser.displayName}) to ProcessBuilder.`)
        let pb = new ProcessBuilder(serv, versionData, modLoaderData, authUser, remote.app.getVersion(), numero)
        setLaunchDetails(Lang.queryJS('landing.dlAsync.launchingGame'))

        // const SERVER_JOINED_REGEX = /\[.+\]: \[CHAT\] [a-zA-Z0-9_]{1,16} joined the game/
        const SERVER_JOINED_REGEX = new RegExp(`\\[.+\\]: \\[CHAT\\] ${authUser.displayName} joined the game`)

        // MineWorld (22/12/2026) : chaque jeu garde son propre processus ; son lancement ne se termine qu'une fois
        let proc
        let charge = false
        const onLoadComplete = () => {
            if(charge) return
            charge = true
            toggleLaunchArea(false)
            if(hasRPC){
                DiscordWrapper.updateDetails(Lang.queryJS('landing.discord.loading'))
                proc.stdout.on('data', gameStateChange)
            }
            proc.stdout.removeListener('data', tempListener)
            proc.stderr.removeListener('data', gameErrorListener)
        }
        const start = Date.now()

        // Attach a temporary listener to the client output.
        // Will wait for a certain bit of text meaning that
        // the client application has started, and we can hide
        // the progress bar stuff.
        const tempListener = function(data){
            // MineWorld (22/12/2026) : ligne par ligne, la sortie du jeu arrive souvent en plusieurs lignes d'un coup
            if(data.split(/\r?\n/).some(l => GAME_LAUNCH_REGEX.test(l.trim()))){
                const diff = Date.now()-start
                if(diff < MIN_LINGER) {
                    setTimeout(onLoadComplete, MIN_LINGER-diff)
                } else {
                    onLoadComplete()
                }
            }
        }

        // Listener for Discord RPC.
        const gameStateChange = function(data){
            if(!hasRPC) return
            data = data.trim()
            if(SERVER_JOINED_REGEX.test(data)){
                DiscordWrapper.updateDetails(Lang.queryJS('landing.discord.joined'))
            } else if(GAME_JOINED_REGEX.test(data)){
                DiscordWrapper.updateDetails(Lang.queryJS('landing.discord.joining'))
            }
        }

        const gameErrorListener = function(data){
            data = data.trim()
            if(data.indexOf('Could not find or load main class net.minecraft.launchwrapper.Launch') > -1){
                loggerLaunchSuite.error('Game launch failed, LaunchWrapper was not downloaded properly.')
                showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), Lang.queryJS('landing.dlAsync.launchWrapperNotDownloaded'))
            }
        }

        try {
            // Build Minecraft process.
            proc = pb.build()

            // Bind listeners to stdout.
            proc.stdout.on('data', tempListener)
            proc.stderr.on('data', gameErrorListener)

            // MineWorld (20/11/2026) : bouton grisé tant que le jeu de ce compte tourne ; il redevient JOUER à la fermeture
            mwJeux.set(mwCleJeu(authUser.uuid, numero), proc)
            mwMajBouton()
            const delai = setTimeout(onLoadComplete, MAX_LINGER)
            proc.on('close', () => {
                clearTimeout(delai)
                mwJeux.delete(mwCleJeu(authUser.uuid, numero))
                onLoadComplete()
                mwMajBouton()
                if(mwJeux.size === 0){
                    // plus aucun jeu ouvert : le launcher revient, on peut relancer tout de suite (jeton renouvelé au clic)
                    mwRevenir()
                    if(hasRPC){
                        loggerLaunchSuite.info('Shutting down Discord Rich Presence..')
                        DiscordWrapper.shutdownRPC()
                        hasRPC = false
                    }
                }
            })

            setLaunchDetails(Lang.queryJS('landing.dlAsync.doneEnjoyServer'))

            // Init Discord Hook
            if(!hasRPC && distro.rawDistribution.discord != null && serv.rawServer.discord != null){
                DiscordWrapper.initRPC(distro.rawDistribution.discord, serv.rawServer.discord)
                hasRPC = true
            }

        } catch(err) {

            loggerLaunchSuite.error('Error during launch', err)
            showLaunchFailure(Lang.queryJS('landing.dlAsync.errorDuringLaunchTitle'), Lang.queryJS('landing.dlAsync.checkConsoleForDetails'))

        }
    }

}

/**
 * News Loading Functions
 */

// DOM Cache
const newsContent                   = document.getElementById('newsContent')
const newsArticleTitle              = document.getElementById('newsArticleTitle')
const newsArticleDate               = document.getElementById('newsArticleDate')
const newsArticleAuthor             = document.getElementById('newsArticleAuthor')
const newsArticleComments           = document.getElementById('newsArticleComments')
const newsNavigationStatus          = document.getElementById('newsNavigationStatus')
const newsArticleContentScrollable  = document.getElementById('newsArticleContentScrollable')
const nELoadSpan                    = document.getElementById('nELoadSpan')

// News slide caches.
let newsActive = false
let newsGlideCount = 0

/**
 * Show the news UI via a slide animation.
 * 
 * @param {boolean} up True to slide up, otherwise false. 
 */
function slide_(up){
    const lCUpper = document.querySelector('#landingContainer > #upper')
    const lCLLeft = document.querySelector('#landingContainer > #lower > #left')
    const lCLCenter = document.querySelector('#landingContainer > #lower > #center')
    const lCLRight = document.querySelector('#landingContainer > #lower > #right')
    const newsBtn = document.querySelector('#landingContainer > #lower > #center #content')
    const landingContainer = document.getElementById('landingContainer')
    const newsContainer = document.querySelector('#landingContainer > #newsContainer')

    newsGlideCount++

    if(up){
        lCUpper.style.top = '-200vh'
        lCLLeft.style.top = '-200vh'
        lCLCenter.style.top = '-200vh'
        lCLRight.style.top = '-200vh'
        newsBtn.style.top = '130vh'
        newsContainer.style.top = '0px'
        //date.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: 'numeric'})
        //landingContainer.style.background = 'rgba(29, 29, 29, 0.55)'
        landingContainer.style.background = 'rgba(0, 0, 0, 0.50)'
        setTimeout(() => {
            if(newsGlideCount === 1){
                lCLCenter.style.transition = 'none'
                newsBtn.style.transition = 'none'
            }
            newsGlideCount--
        }, 2000)
    } else {
        setTimeout(() => {
            newsGlideCount--
        }, 2000)
        landingContainer.style.background = null
        lCLCenter.style.transition = null
        newsBtn.style.transition = null
        newsContainer.style.top = '100%'
        lCUpper.style.top = '0px'
        lCLLeft.style.top = '0px'
        lCLCenter.style.top = '0px'
        lCLRight.style.top = '0px'
        newsBtn.style.top = '10px'
    }
}

// Bind news button.
document.getElementById('newsButton').onclick = () => {
    // Toggle tabbing.
    if(newsActive){
        $('#landingContainer *').removeAttr('tabindex')
        $('#newsContainer *').attr('tabindex', '-1')
    } else {
        $('#landingContainer *').attr('tabindex', '-1')
        $('#newsContainer, #newsContainer *, #lower, #lower #center *').removeAttr('tabindex')
        if(newsAlertShown){
            $('#newsButtonAlert').fadeOut(2000)
            newsAlertShown = false
            ConfigManager.setNewsCacheDismissed(true)
            ConfigManager.save()
        }
    }
    slide_(!newsActive)
    newsActive = !newsActive
}

// Array to store article meta.
let newsArr = null

// News load animation listener.
let newsLoadingListener = null

/**
 * Set the news loading animation.
 * 
 * @param {boolean} val True to set loading animation, otherwise false.
 */
function setNewsLoading(val){
    if(val){
        const nLStr = Lang.queryJS('landing.news.checking')
        let dotStr = '..'
        nELoadSpan.innerHTML = nLStr + dotStr
        newsLoadingListener = setInterval(() => {
            if(dotStr.length >= 3){
                dotStr = ''
            } else {
                dotStr += '.'
            }
            nELoadSpan.innerHTML = nLStr + dotStr
        }, 750)
    } else {
        if(newsLoadingListener != null){
            clearInterval(newsLoadingListener)
            newsLoadingListener = null
        }
    }
}

// Bind retry button.
newsErrorRetry.onclick = () => {
    $('#newsErrorFailed').fadeOut(250, () => {
        initNews()
        $('#newsErrorLoading').fadeIn(250)
    })
}

newsArticleContentScrollable.onscroll = (e) => {
    if(e.target.scrollTop > Number.parseFloat($('.newsArticleSpacerTop').css('height'))){
        newsContent.setAttribute('scrolled', '')
    } else {
        newsContent.removeAttribute('scrolled')
    }
}

/**
 * Reload the news without restarting.
 * 
 * @returns {Promise.<void>} A promise which resolves when the news
 * content has finished loading and transitioning.
 */
function reloadNews(){
    return new Promise((resolve, reject) => {
        $('#newsContent').fadeOut(250, () => {
            $('#newsErrorLoading').fadeIn(250)
            initNews().then(() => {
                resolve()
            })
        })
    })
}

let newsAlertShown = false

/**
 * Show the news alert indicating there is new news.
 */
function showNewsAlert(){
    newsAlertShown = true
    $(newsButtonAlert).fadeIn(250)
}

async function digestMessage(str) {
    const msgUint8 = new TextEncoder().encode(str)
    const hashBuffer = await crypto.subtle.digest('SHA-1', msgUint8)
    const hashArray = Array.from(new Uint8Array(hashBuffer))
    const hashHex = hashArray
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    return hashHex
}

/**
 * Initialize News UI. This will load the news and prepare
 * the UI accordingly.
 * 
 * @returns {Promise.<void>} A promise which resolves when the news
 * content has finished loading and transitioning.
 */
async function initNews(){

    setNewsLoading(true)

    const news = await loadNews()

    newsArr = news?.articles || null

    if(newsArr == null){
        // News Loading Failed
        setNewsLoading(false)

        await $('#newsErrorLoading').fadeOut(250).promise()
        await $('#newsErrorFailed').fadeIn(250).promise()

    } else if(newsArr.length === 0) {
        // No News Articles
        setNewsLoading(false)

        ConfigManager.setNewsCache({
            date: null,
            content: null,
            dismissed: false
        })
        ConfigManager.save()

        await $('#newsErrorLoading').fadeOut(250).promise()
        await $('#newsErrorNone').fadeIn(250).promise()
    } else {
        // Success
        setNewsLoading(false)

        const lN = newsArr[0]
        const cached = ConfigManager.getNewsCache()
        let newHash = await digestMessage(lN.content)
        let newDate = new Date(lN.date)
        let isNew = false

        if(cached.date != null && cached.content != null){

            if(new Date(cached.date) >= newDate){

                // Compare Content
                if(cached.content !== newHash){
                    isNew = true
                    showNewsAlert()
                } else {
                    if(!cached.dismissed){
                        isNew = true
                        showNewsAlert()
                    }
                }

            } else {
                isNew = true
                showNewsAlert()
            }

        } else {
            isNew = true
            showNewsAlert()
        }

        if(isNew){
            ConfigManager.setNewsCache({
                date: newDate.getTime(),
                content: newHash,
                dismissed: false
            })
            ConfigManager.save()
        }

        const switchHandler = (forward) => {
            let cArt = parseInt(newsContent.getAttribute('article'))
            let nxtArt = forward ? (cArt >= newsArr.length-1 ? 0 : cArt + 1) : (cArt <= 0 ? newsArr.length-1 : cArt - 1)
    
            displayArticle(newsArr[nxtArt], nxtArt+1)
        }

        document.getElementById('newsNavigateRight').onclick = () => { switchHandler(true) }
        document.getElementById('newsNavigateLeft').onclick = () => { switchHandler(false) }
        await $('#newsErrorContainer').fadeOut(250).promise()
        displayArticle(newsArr[0], 1)
        await $('#newsContent').fadeIn(250).promise()
    }


}

/**
 * Add keyboard controls to the news UI. Left and right arrows toggle
 * between articles. If you are on the landing page, the up arrow will
 * open the news UI.
 */
document.addEventListener('keydown', (e) => {
    if(newsActive){
        if(e.key === 'ArrowRight' || e.key === 'ArrowLeft'){
            document.getElementById(e.key === 'ArrowRight' ? 'newsNavigateRight' : 'newsNavigateLeft').click()
        }
        // Interferes with scrolling an article using the down arrow.
        // Not sure of a straight forward solution at this point.
        // if(e.key === 'ArrowDown'){
        //     document.getElementById('newsButton').click()
        // }
    } else {
        // MineWorld : plus de panneau d'actualités qui glisse (les actualités ont leur page dans le menu).
    }
})

/**
 * Display a news article on the UI.
 * 
 * @param {Object} articleObject The article meta object.
 * @param {number} index The article index.
 */
function displayArticle(articleObject, index){
    newsArticleTitle.innerHTML = articleObject.title
    newsArticleTitle.href = articleObject.link
    newsArticleAuthor.innerHTML = 'by ' + articleObject.author
    newsArticleDate.innerHTML = articleObject.date
    newsArticleComments.innerHTML = articleObject.comments
    newsArticleComments.href = articleObject.commentsLink
    newsArticleContentScrollable.innerHTML = '<div id="newsArticleContentWrapper"><div class="newsArticleSpacerTop"></div>' + articleObject.content + '<div class="newsArticleSpacerBot"></div></div>'
    Array.from(newsArticleContentScrollable.getElementsByClassName('bbCodeSpoilerButton')).forEach(v => {
        v.onclick = () => {
            const text = v.parentElement.getElementsByClassName('bbCodeSpoilerText')[0]
            text.style.display = text.style.display === 'block' ? 'none' : 'block'
        }
    })
    newsNavigationStatus.innerHTML = Lang.query('ejs.landing.newsNavigationStatus', {currentPage: index, totalPages: newsArr.length})
    newsContent.setAttribute('article', index-1)
}

/**
 * Load news information from the RSS feed specified in the
 * distribution index.
 */
async function loadNews(){

    const distroData = await DistroAPI.getDistribution()
    if(!distroData.rawDistribution.rss) {
        loggerLanding.debug('No RSS feed provided.')
        return null
    }

    const promise = new Promise((resolve, reject) => {
        
        const newsFeed = distroData.rawDistribution.rss
        const newsHost = new URL(newsFeed).origin + '/'
        $.ajax({
            url: newsFeed,
            success: (data) => {
                const items = $(data).find('item')
                const articles = []

                for(let i=0; i<items.length; i++){
                // JQuery Element
                    const el = $(items[i])

                    // Resolve date.
                    const date = new Date(el.find('pubDate').text()).toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: 'numeric'})

                    // Resolve comments.
                    let comments = el.find('slash\\:comments').text() || '0'
                    comments = comments + ' Comment' + (comments === '1' ? '' : 's')

                    // Fix relative links in content.
                    let content = el.find('content\\:encoded').text()
                    let regex = /src="(?!http:\/\/|https:\/\/)(.+?)"/g
                    let matches
                    while((matches = regex.exec(content))){
                        content = content.replace(`"${matches[1]}"`, `"${newsHost + matches[1]}"`)
                    }

                    let link   = el.find('link').text()
                    let title  = el.find('title').text()
                    let author = el.find('dc\\:creator').text()

                    // Generate article.
                    articles.push(
                        {
                            link,
                            title,
                            date,
                            author,
                            content,
                            comments,
                            commentsLink: link + '#comments'
                        }
                    )
                }
                resolve({
                    articles
                })
            },
            timeout: 2500
        }).catch(err => {
            resolve({
                articles: null
            })
        })
    })

    return await promise
}
