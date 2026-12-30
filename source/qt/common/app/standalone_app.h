#ifndef XTOOL_STANDALONE_APP_H
#define XTOOL_STANDALONE_APP_H

#if defined(XTOOL_STANDALONE_APP)

#include <QString>

class QApplication;

namespace xtool {
namespace standalone {

/** Application identity derived from the compile-time profile. */
QString profileAppName();
QString profileOrgName();
QString profileDisplayName();

/**
 * Runs a single-plugin standalone application:
 *  - isolates user data/settings under the profile app name,
 *  - seeds bundled web plugin packages (if any),
 *  - initializes PluginManager and opens the profile plugin as the main window,
 *  - quits when that window closes.
 * Returns the process exit code.
 */
int runStandaloneApp(QApplication &app);

} // namespace standalone
} // namespace xtool

#endif // XTOOL_STANDALONE_APP

#endif // XTOOL_STANDALONE_APP_H
