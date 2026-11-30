import { exec } from "node:child_process";
import { promisify } from "node:util";
import { isWindows } from "../../utilities/osUtilities";
import mariadb, { type Pool } from "mariadb";

/**
 * Creates and manages a maria docker container for tests.
 *
 * **Note:** for this tests to work, you need the following prerequisites:
 * - under Windows: you need podman installed and the podman machine must be running. You can verify it by running `podman -v` and `podman machine list` in your CMD or PowerShell.
 * - under Linux and mac: you need docker installed. You can verify it by running `docker -v`.
 * - optional under Linux: set `CONTAINER_COMMAND=podman` to use podman instead of docker (see `DEV_NOTES.md`).
 */
export class DockerTestUtils {
  /**
   * The username for the created database.
   */
  static readonly username = "root";

  /**
   * The password for the created database.
   */
  static readonly password = "root";

  /**
   * The name of the database of the docker container.
   */
  static readonly dbName = "data";

  /**
   * The name of the container.
   */
  private static readonly containerNamePrefix = "vscode-liquibase-";

  /**
   * The command used to manage the containers.
   *
   * Defaults to podman under Windows (the docker installation inside WSL is no longer supported)
   * and to docker under Linux and macOS.
   *
   * Can be overridden with the environment variable `CONTAINER_COMMAND`, for example
   * `export CONTAINER_COMMAND=podman` to use podman under Linux.
   */
  private static readonly docker = process.env.CONTAINER_COMMAND?.trim() || (isWindows() ? "podman" : "docker");

  /**
   * The connection pool to the mariaDB without any database.
   */
  private static readonly pool = this.createPool();

  /**
   * The IP address used for any docker container.
   * Do not get this field directly, use `getDockerIP` instead.
   */
  private static dockerIP: string | undefined;

  /**
   * Gets the IP address that should be used for any connections to the database.
   *
   * @returns the IP that should be used for the docker address
   */
  static getDockerIP(): string {
    if (this.dockerIP) {
      return this.dockerIP;
    }

    const dockerIPVariable = process.env.DOCKER_IP;
    if (dockerIPVariable === undefined) {
      this.dockerIP = "localhost";
    } else {
      this.dockerIP = dockerIPVariable.trim();
    }

    return this.dockerIP;
  }

  /**
   * Starts a docker container and waits until the database inside it accepts connections.
   *
   * A container with the same name from a previous (failed) test run is removed first, so a
   * leftover container can no longer break the start with a "name is already in use" error.
   *
   * You want to check the status of the container with `checkContainerStatus` afterwards.
   *
   * @param containerName - The container that should be started
   * @param exposedPort - the port number that should be exposed in the container
   * @returns the id of the started container
   */
  static async startContainer(containerName: string = "mariadb", exposedPort: number = 3310): Promise<string> {
    // a leftover container of a previous run (e.g. after a failed test) would make the run fail
    await this.removeContainerIfExists(containerName);

    let command: string = "";
    switch (containerName) {
      case "mariadb": {
        command = `${this.docker} run -d -p ${exposedPort}:3306 --name ${
          this.containerNamePrefix + containerName
        } -e MYSQL_ROOT_PASSWORD=${this.password} -e MYSQL_USER=${this.username} -e MYSQL_DATABASE=${
          this.dbName
        } mariadb:11.8.3`;
        break;
      }

      case "postgres": {
        command = `${this.docker} run -d -p ${exposedPort}:5432 --name ${
          this.containerNamePrefix + containerName
        } -e POSTGRES_PASSWORD=${this.password} -e POSTGRES_USER=${this.username} -e POSTGRES_DB=${
          this.dbName
        } postgres:16.13`;
        break;
      }

      default: {
        break;
      }
    }

    const containerId = await this.executeCommand(command);

    // the container is up, but the database inside it needs some time to accept connections.
    // Without this wait the first query of a test suite can fail with "Pool fails to create connection".
    await this.waitForContainerReady(containerName);

    return containerId;
  }

  /**
   * Stops and removes the docker container.
   *
   * A container that does not exist anymore is not an error, otherwise a failed test would be
   * hidden behind an error of the cleanup.
   *
   * @param containerName - Container that should be removed
   * @returns The id of the removed container
   */
  static async stopAndRemoveContainer(containerName: string = "mariadb"): Promise<string> {
    try {
      const command = `${this.docker} container rm --force -v ${this.containerNamePrefix + containerName}`;

      return await this.executeCommand(command);
    } catch (error) {
      // the container may already be removed - this must not fail the cleanup
      console.warn(`Could not remove the container ${containerName}: ${error}`);
      return "";
    }
  }

  /**
   * Removes a container with the given name, if it exists.
   *
   * @param containerName - the name of the container that should be removed
   */
  private static async removeContainerIfExists(containerName: string): Promise<void> {
    try {
      await this.executeCommand(`${this.docker} container rm --force -v ${this.containerNamePrefix + containerName}`);
    } catch {
      // there was no leftover container to remove
    }
  }

  /**
   * Waits until the database inside the container accepts connections.
   *
   * @param containerName - the name of the container
   */
  private static async waitForContainerReady(containerName: string): Promise<void> {
    const fullContainerName = this.containerNamePrefix + containerName;
    let readinessCommand: string;

    switch (containerName) {
      case "mariadb": {
        // use TCP (127.0.0.1), because the temporary initialization server of the image
        // is only available via socket and would report ready too early
        readinessCommand = `${this.docker} exec -e MYSQL_PWD=${this.password} ${fullContainerName} mariadb -h 127.0.0.1 -u${this.username} -e "SELECT 1;" ${this.dbName}`;
        break;
      }

      case "postgres": {
        readinessCommand = `${this.docker} exec -e PGPASSWORD=${this.password} ${fullContainerName} psql -h 127.0.0.1 -U ${this.username} -d ${this.dbName} -c "SELECT 1;"`;
        break;
      }

      default: {
        return;
      }
    }

    // use a wall-clock deadline instead of a number of attempts, because every exec itself takes
    // some time (especially with podman on Windows). Otherwise the wait could exceed the mocha
    // timeout of the surrounding setup hook.
    const readinessTimeout = 45_000;
    const deadline = Date.now() + readinessTimeout;
    let lastError: unknown;

    while (Date.now() < deadline) {
      try {
        await this.executeCommand(readinessCommand);
        return;
      } catch (error) {
        lastError = error;

        if (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
    }

    throw new Error(`The container ${fullContainerName} did not become ready within ${readinessTimeout} ms`, {
      cause: lastError,
    });
  }

  /**
   * Checks the status of the specified container and the availability of the database within it.
   *
   * @param containerName - The name of the container to check.
   * @returns A Promise that resolves when the container status and database availability are checked.
   */
  static async checkContainerStatus(containerName: string = "mariadb"): Promise<void> {
    const fullContainerName = this.containerNamePrefix + containerName;

    // check if container is running
    const running = await this.repeatCommand(`${this.docker} inspect -f '{{.State.Running}}' ${fullContainerName}`);

    if (running && running.trim() === "true") {
      switch (containerName) {
        case "mariadb": {
          // install mysql to the container
          await this.repeatCommand(
            `${this.docker} exec ${fullContainerName} sh -c "apt-get update && apt-get install -y mysql-client"`
          );

          // check if database is available
          await this.repeatCommand(
            `${this.docker} exec ${fullContainerName} mysql -u${this.username} -p${this.password} -e "SELECT 1;"`
          );
          break;
        }

        // check if database is available
        case "postgres": {
          await this.repeatCommand(`${this.docker} exec ${fullContainerName} psql ${this.dbName} -c "SELECT 1;"`);

          // create the needed schema
          await this.repeatCommand(
            `${this.docker} exec ${fullContainerName} psql ${this.dbName} -c "CREATE SCHEMA ${this.dbName};"`
          );

          break;
        }

        default: {
          break;
        }
      }
    }
  }

  /**
   * Repeatedly tries a command with a wait timeout in between.
   * This should be used for commands that need wait for the initialization of docker containers.
   *
   * @param command - the command that should be executed
   * @returns the result of the command
   */
  private static async repeatCommand(command: string): Promise<string | undefined> {
    const maxRetries = 20;
    for (let index = 1; index <= maxRetries; index++) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const result = await this.executeCommand(command);
        return result;
      } catch (error) {
        if (index === maxRetries) {
          throw error;
        }
      }
    }
  }

  /**
   * Executes a command.
   *
   * @param command - the command that should be executed
   * @returns the output of the command
   */
  private static async executeCommand(command: string): Promise<string> {
    const { stdout, stderr } = await promisify(exec)(command);

    if (stderr) {
      console.error(stderr);
    }

    return stdout;
  }

  /**
   * Executes an SQL command on a MariaDB pool.
   *
   * @param command - The SQL command to execute.
   * @param pool - The MariaDB pool to execute the command on.
   * @returns A Promise resolving to the result of the SQL command execution.
   */
  static async executeMariaDBSQL(command: string, pool?: Pool): Promise<string> {
    const usedPool = pool || this.pool;

    let conn;
    try {
      conn = await usedPool.getConnection();
      const result = await conn.query(command);
      return result;
    } catch (error) {
      conn?.destroy();
      console.error(error);
      return "";
    } finally {
      conn?.destroy();
    }
  }

  /**
   * Creates a pool for the database.
   *
   * @param database - the name of the database
   * @returns the created pool
   */
  static createPool(database?: string): Pool {
    return mariadb.createPool({
      host: this.getDockerIP(),
      user: this.username,
      password: this.password,
      connectionLimit: 10,
      port: 3310,
      database: database,
    });
  }

  /**
   * Resets the database by dropping and creating the schema.
   */
  static async resetDB(): Promise<void> {
    await this.executeMariaDBSQL("DROP SCHEMA data", this.pool);
    await this.executeMariaDBSQL("CREATE SCHEMA data", this.pool);
  }
}
