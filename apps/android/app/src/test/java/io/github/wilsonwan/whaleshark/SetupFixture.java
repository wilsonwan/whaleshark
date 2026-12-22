package io.github.wilsonwan.whaleshark;

import io.github.wilsonwan.whaleshark.connection.MachineConnection;
import io.github.wilsonwan.whaleshark.setup.MachineSetup;
import io.github.wilsonwan.whaleshark.setup.ReleaseFile;
import io.github.wilsonwan.whaleshark.setup.Script;
import io.github.wilsonwan.whaleshark.setup.ServerRelease;
import kotlinx.coroutines.CoroutineScope;

final class SetupFixture {
    static MachineSetup withRelease(MachineConnection machine, CoroutineScope scope) {
        var stage = new Script("stage ", "");
        var install = new Script("install ", "");
        var file = new ReleaseFile("test", 42, "", "", stage, install, install);
        var release = new ServerRelease("2.0.0", file, file);
        return new MachineSetup(machine, scope, release, (url, next) -> false, target -> true);
    }
}
